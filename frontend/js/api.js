/**
 * F1 PULSE — Central API service.
 * ---------------------------------------------------------------------------
 * The UI never imports mock data directly; it calls these functions.
 * Every function resolves to an envelope:
 *     { data, meta: { source, fetchedAt, note? } }
 * `meta.source` is one of: 'sample' | 'jolpica' | 'open-meteo' | 'openf1' | 'backend'
 * so the UI can always label what it is showing (sample ≠ live).
 *
 * Modes (Settings → Data source, persisted in localStorage):
 *   sample – synthetic data from js/data/mockData.js (default)
 *   live   – real endpoints where an adapter exists, otherwise sample with a clear label
 *
 * Integration points:
 *   Jolpica F1  → standings, calendar        (adapters below, ready)
 *   Open-Meteo  → race-weekend forecast      (adapter below, ready)
 *   OpenF1      → live timing, laps, stints  (stub: see OPENF1 section)
 *   FastAPI     → one aggregated backend     (set BACKEND_URL; tried first when set)
 */
import * as mock from './data/mockData.js';
export { findTeam as teamOf } from './data/mockData.js';
import { standardStrategies, undercutValue, pitWindow, estimateLap } from './data/model.js';
import { CONFIG, API_BASE_URL } from './config.js';
export { CONFIG, API_BASE_URL };

const MODE_KEY = 'f1pulse.mode';
export const getMode = () => { try { return localStorage.getItem(MODE_KEY) || 'live'; } catch { return 'live'; } };
export const setMode = (m) => { try { localStorage.setItem(MODE_KEY, m); } catch { /* storage unavailable */ } };

export class ApiError extends Error {
  constructor(message, { source, status, isAborted = false } = {}) {
    super(message);
    this.name = isAborted ? 'AbortError' : 'ApiError';
    this.source = source;
    this.status = status;
    this.isAborted = isAborted;
  }
}

// ---------- helpers ----------
const wrap = (data, source = 'sample', extra = {}) => ({ data, meta: { source, fetchedAt: new Date().toISOString(), ...extra } });
const delay = () => new Promise((r) => { const [a, b] = CONFIG.sampleLatencyMs; setTimeout(r, a + Math.random() * (b - a)); });
const sample = async (data, note) => { await delay(); return wrap(structuredClone(data), 'sample', note ? { note } : {}); };

async function getJSON(url, source, { signal: externalSignal, timeoutMs } = {}) {
  const effectiveTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : CONFIG.timeoutMs;
  const ctrl = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => ctrl.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new ApiError(`${source} request cancelled`, { source, isAborted: true });
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, effectiveTimeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new ApiError(`${source} responded ${res.status}`, { source, status: res.status });
    return await res.json();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err.name === 'AbortError' && !timedOut && externalSignal?.aborted) {
      throw new ApiError(`${source} request cancelled`, { source, isAborted: true });
    }
    throw new ApiError(
      err.name === 'AbortError' ? `${source} timed out after ${Math.round(effectiveTimeoutMs / 1000)}s` : `Could not reach ${source}`,
      { source }
    );
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

const isLive = () => getMode() === 'live';

// ---------- Jolpica adapters (Ergast-compatible) ----------
const JOLPICA = {
  async driverStandings(season) {
    const j = await getJSON(`${CONFIG.urls.jolpica}/${season}/driverStandings.json`, 'Jolpica');
    const list = j?.MRData?.StandingsTable?.StandingsLists?.[0]?.DriverStandings;
    if (!list?.length) throw new ApiError(`No driver standings for ${season} yet`, { source: 'Jolpica' });
    return list.map((s) => {
      const team = mock.findTeam(s.Constructors?.[s.Constructors.length - 1]?.constructorId);
      return {
        position: +s.position, code: s.Driver.code || s.Driver.familyName.slice(0, 3).toUpperCase(), number: +s.Driver.permanentNumber || 0,
        firstName: s.Driver.givenName, lastName: s.Driver.familyName, name: `${s.Driver.givenName} ${s.Driver.familyName}`,
        nationality: s.Driver.nationality || null, dob: s.Driver.dateOfBirth || null, driverId: s.Driver.driverId,
        teamId: team.id, points: +s.points, wins: +s.wins, podiums: null, positionChange: 0,
      };
    });
  },
  async constructorStandings(season) {
    const j = await getJSON(`${CONFIG.urls.jolpica}/${season}/constructorStandings.json`, 'Jolpica');
    const list = j?.MRData?.StandingsTable?.StandingsLists?.[0]?.ConstructorStandings;
    if (!list?.length) throw new ApiError(`No constructor standings for ${season} yet`, { source: 'Jolpica' });
    return list.map((s) => {
      const t = mock.findTeam(s.Constructor.constructorId);
      return { position: +s.position, id: t.id, name: s.Constructor.name, short: t.short, color: t.color, points: +s.points, wins: +s.wins, positionChange: 0 };
    });
  },
  async schedule(season) {
    const j = await getJSON(`${CONFIG.urls.jolpica}/${season}.json`, 'Jolpica');
    const races = j?.MRData?.RaceTable?.Races;
    if (!races?.length) throw new ApiError(`No calendar for ${season}`, { source: 'Jolpica' });
    const now = Date.now();
    let nextSet = false;
    return races.map((r) => {
      const t = new Date(`${r.date}T${r.time || '12:00:00Z'}`).getTime();
      const done = t < now;
      const status = done ? 'completed' : nextSet ? 'upcoming' : (nextSet = true, 'next');
      return { round: +r.round, name: r.raceName, country: r.Circuit.Location.country, circuit: r.Circuit.circuitName, date: r.date, status, raw: r };
    });
  },
  async driverResults(driverCodeOrId, season) {
    const j = await getJSON(`${CONFIG.urls.jolpica}/${season}/drivers/${driverCodeOrId}/results.json?limit=100`, 'Jolpica');
    const races = j?.MRData?.RaceTable?.Races || [];
    return races.map((r) => {
      const res = r.Results?.[0];
      return {
        round: +r.round,
        raceName: r.raceName,
        circuit: r.Circuit?.circuitName,
        country: r.Circuit?.Location?.country,
        grid: res?.grid ? +res.grid : null,
        position: res?.position ? +res.position : null,
        positionText: res?.positionText || null,
        points: res?.points ? +res.points : 0,
        status: res?.status || 'Finished',
        fastestLap: res?.FastestLap?.Time?.time || null,
        fastestLapRank: res?.FastestLap?.rank ? +res.FastestLap.rank : null,
      };
    });
  },
};

// ---------- Open-Meteo adapter ----------
async function openMeteoForecast(lat, lng) {
  const q = `latitude=${lat}&longitude=${lng}&hourly=temperature_2m,precipitation_probability,wind_speed_10m&current=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,precipitation&forecast_days=7&timezone=auto`;
  const j = await getJSON(`${CONFIG.urls.openMeteo}?${q}`, 'Open-Meteo');
  return j;
}

// ---------- OpenF1 (live timing) ----------
const OPENF1 = {
  async sessions(year) {
    const q = year ? `?year=${year}` : '';
    const list = await getJSON(`${CONFIG.urls.openf1}/sessions${q}`, 'OpenF1');
    return (list || []).map(s => ({
      sessionKey: s.session_key,
      sessionName: s.session_name,
      sessionType: s.session_type,
      circuitShort: s.circuit_short_name,
      country: s.country_name,
      dateStart: s.date_start,
      dateEnd: s.date_end,
      year: s.year,
    }));
  },
  async liveLaps(sessionKey) {
    return await getJSON(`${CONFIG.urls.openf1}/laps?session_key=${sessionKey}`, 'OpenF1');
  },
  async intervals(sessionKey) {
    return await getJSON(`${CONFIG.urls.openf1}/intervals?session_key=${sessionKey}`, 'OpenF1');
  },
  async raceControl(sessionKey) {
    return await getJSON(`${CONFIG.urls.openf1}/race_control?session_key=${sessionKey}`, 'OpenF1');
  },
};

// In-flight request de-duplication cache
const inflightRequests = new Map();

// ---------- FastAPI backend ----------
async function backend(path, { signal, timeoutMs } = {}) {
  if (!CONFIG.urls.backend) return null;
  if (!isLive()) return null; // In sample mode, maintain pure sample mode

  if (!signal && inflightRequests.has(path)) {
    return inflightRequests.get(path);
  }

  const promise = (async () => {
    try {
      const res = await getJSON(`${CONFIG.urls.backend}${path}`, 'F1 Pulse backend', { signal, timeoutMs });
      if (res && typeof res === 'object' && 'data' in res && 'meta' in res) {
        return res;
      }
      return wrap(res?.data ?? res, 'backend');
    } finally {
      if (!signal) inflightRequests.delete(path);
    }
  })();

  if (!signal) inflightRequests.set(path, promise);
  return promise;
}

// ===========================================================================
// Public API
// ===========================================================================
export async function getHealth() {
  const b = await backend('/health');
  if (b) return b;
  return wrap({ status: 'offline', version: '0.0.0', providers: [] }, 'local', { note: 'Backend unreachable' });
}

export async function getSeasons() { return sample(mock.SEASONS); }

export async function getSeasonSummary(season = 2027, opts = {}) {
  const sNum = +season;
  const timeoutMs = opts?.timeoutMs ?? CONFIG.endpointTimeouts?.seasonSummaryMs ?? 22000;
  const b = await backend(`/seasons/${sNum}/summary`, { ...opts, timeoutMs });
  if (b) return b;
  if (isLive()) {
    if (sNum === 2027) {
      return wrap({ season: 2027, totalRaces: mock.RACES_2027.length, completedRaces: 0, drivers: 0, constructors: 0 }, 'backend');
    }
    const [ds, cs, cal] = await Promise.all([JOLPICA.driverStandings(sNum), JOLPICA.constructorStandings(sNum), JOLPICA.schedule(sNum)]);
    return wrap({ season: sNum, totalRaces: cal.length, completedRaces: cal.filter((r) => r.status === 'completed').length, drivers: ds.length, constructors: cs.length }, 'jolpica');
  }
  if (sNum === 2027) {
    return sample({ season: 2027, totalRaces: mock.RACES_2027.length, completedRaces: 0, drivers: 0, constructors: 0 });
  }
  return sample({ ...mock.SEASON_SUMMARY, season: sNum });
}

export async function getDriverStandings(season = 2027, opts = {}) {
  const sNum = +season;
  const b = await backend(`/standings/drivers?season=${sNum}`, opts);
  if (b) return b;
  if (isLive()) {
    try {
      return wrap(await JOLPICA.driverStandings(sNum), 'jolpica');
    } catch (err) {
      if (sNum === 2027) return wrap([], 'jolpica', { note: '2027 standings are not available before the season begins.' });
      throw err;
    }
  }
  if (sNum === 2027) return sample([], '2027 standings are not available before the season begins.');
  return sample(mock.DRIVERS);
}

export async function getConstructorStandings(season = 2027) {
  const sNum = +season;
  const b = await backend(`/standings/constructors?season=${sNum}`);
  if (b) return b;
  if (isLive()) {
    try {
      return wrap(await JOLPICA.constructorStandings(sNum), 'jolpica');
    } catch (err) {
      if (sNum === 2027) return wrap([], 'jolpica', { note: '2027 constructor standings are not available before the season begins.' });
      throw err;
    }
  }
  if (sNum === 2027) return sample([], '2027 constructor standings are not available before the season begins.');
  return sample(mock.CONSTRUCTORS);
}

export async function getCalendar(season = 2027) {
  const sNum = +season;
  const b = await backend(`/calendar?season=${sNum}`);
  if (b) return b;
  if (isLive()) {
    if (sNum === 2027) return wrap(structuredClone(mock.RACES_2027), 'backend');
    return wrap(await JOLPICA.schedule(sNum), 'jolpica');
  }
  if (sNum === 2027) return sample(mock.RACES_2027);
  return sample(mock.RACES);
}

export async function getPreSeasonTesting(season = 2027) {
  const sNum = +season;
  if (sNum !== 2027) return wrap(null, 'sample');
  const b = await backend(`/calendar/testing?season=${sNum}`);
  if (b) return b;
  if (isLive()) return wrap(structuredClone(mock.PRE_SEASON_TESTING_2027), 'backend');
  return sample(mock.PRE_SEASON_TESTING_2027);
}

export async function getNextRace(season = 2027) {
  const sNum = +season;
  if (isLive()) {
    const b = await backend(`/races/next?season=${sNum}`);
    if (b) {
      const meta = { ...b.meta };
      const disclaimer = 'Track layout geometry is schematic sample illustration.';
      meta.note = meta.note ? `${meta.note}. ${disclaimer}` : disclaimer;
      return {
        data: {
          ...b.data,
          trackPath: mock.NEXT_RACE.trackPath,
          startFinish: mock.NEXT_RACE.startFinish,
        },
        meta,
      };
    }
    if (sNum === 2027) {
      return wrap(structuredClone(mock.NEXT_RACE_2027), 'backend', { note: 'Official 2027 FIA calendar. Track map is schematic.' });
    }
    const cal = await JOLPICA.schedule(season);
    const next = cal.find((r) => r.status === 'next') || cal[cal.length - 1];
    if (next) {
      const r = next.raw;
      const loc = r.Circuit.Location;
      const start = new Date(`${r.date}T${r.time || '12:00:00Z'}`).toISOString();
      const sessions = [['FirstPractice', 'Practice 1'], ['SecondPractice', 'Practice 2'], ['ThirdPractice', 'Practice 3'], ['SprintQualifying', 'Sprint Qualifying'], ['Sprint', 'Sprint'], ['Qualifying', 'Qualifying']]
        .filter(([k]) => r[k]).map(([k, name]) => ({ name, start: new Date(`${r[k].date}T${r[k].time || '12:00:00Z'}`).toISOString() }));
      sessions.push({ name: 'Race', start });
      const note = next.status === 'next'
        ? 'Track map is schematic. Length and laps are not provided by this source.'
        : `Season ${season} completed — showing final round. Track map is schematic.`;
      return wrap({
        ...mock.NEXT_RACE, round: next.round, name: next.name, country: next.country, circuit: next.circuit, locality: loc.locality,
        lat: +loc.lat, lng: +loc.long, raceDate: start, sessions, lengthKm: null, laps: null, status: next.status,
      }, 'jolpica', { note });
    }
    throw new ApiError(`No upcoming race found for season ${season}`, { source: 'Jolpica' });
  }
  if (sNum === 2027) return sample(mock.NEXT_RACE_2027);
  return sample(mock.NEXT_RACE);
}

export async function getWeatherForecast(lat, lng, opts = {}) {
  const { date = null, sessionKey = null, signal = undefined } = opts || {};
  const timeoutMs = opts?.timeoutMs ?? CONFIG.endpointTimeouts?.weatherMs ?? 20000;
  if (isLive()) {
    const qs = new URLSearchParams({ latitude: String(lat), longitude: String(lng) });
    if (date) qs.set('date', date);
    if (sessionKey != null && /^\d+$/.test(String(sessionKey))) qs.set('session_key', String(sessionKey));
    const b = await backend(`/weather?${qs.toString()}`, { signal, timeoutMs });
    if (b) return b;
    const j = await openMeteoForecast(lat, lng);
    const c = j.current;
    return wrap({
      mode: 'current',
      forecastAvailable: true,
      now: { airTemp: Math.round(c.temperature_2m), trackTemp: null, humidity: c.relative_humidity_2m, rainProbability: j.hourly.precipitation_probability[0] ?? null, rainfall: c.precipitation, windSpeed: Math.round(c.wind_speed_10m), windDirection: c.wind_direction_10m, condition: c.precipitation > 0 ? 'Rain' : 'Dry' },
      forecast: { hours: j.hourly.time.slice(0, 24).map((t) => t.slice(11, 16)), airTemp: j.hourly.temperature_2m.slice(0, 24), trackTemp: null, rainProbability: j.hourly.precipitation_probability.slice(0, 24), windSpeed: j.hourly.wind_speed_10m.slice(0, 24) },
    }, 'open-meteo', { note: 'Track-surface temperature is not provided by Open-Meteo (2m air temperature only).' });
  }
  return sample({
    mode: 'sample',
    eventDate: date || null,
    forecastAvailable: true,
    now: mock.WEATHER_NOW,
    forecast: mock.WEATHER_FORECAST,
    sessionWeather: null,
  }, 'Sample circuit weather conditions.');
}

export async function getDrivers(season = mock.SEASON_SUMMARY.season, opts = {}) { return getDriverStandings(season, opts); }

/** Lap / stint / sector data for one driver. OpenF1 target: /laps + /stints?driver_number=… */
export async function getDriverRace(code, season = mock.SEASON_SUMMARY.season, sessionKey = null, opts = {}) {
  if (isLive()) {
    const query = sessionKey ? `?session=${sessionKey}` : `?season=${season}`;
    const timeoutMs = opts?.timeoutMs ?? CONFIG.endpointTimeouts?.telemetryMs ?? 25000;
    const b = await backend(`/drivers/${code}/race${query}`, { ...opts, timeoutMs });
    if (b) return b;
    throw new ApiError(`Telemetry not available for driver ${code}${sessionKey ? ` in session ${sessionKey}` : ` in season ${season}`}`, { source: 'OpenF1' });
  }
  return sample(mock.getSampleRace(code), 'Sample lap data, not from a real session.');
}

/** Driver season race results (finishing positions, grid positions, points per race) */
export async function getDriverSeasonResults(driverCode, season = mock.SEASON_SUMMARY.season, opts = {}) {
  if (isLive()) {
    try {
      const timeoutMs = opts?.timeoutMs ?? CONFIG.endpointTimeouts?.seasonSummaryMs ?? 22000;
      const b = await backend(`/drivers/${driverCode}/results?season=${season}`, { ...opts, timeoutMs });
      if (b && Array.isArray(b.data) && b.data.length > 0) return b;
    } catch (err) {
      if (err?.isAborted) throw err;
    }

    try {
      const results = await JOLPICA.driverResults(driverCode, season);
      if (results?.length) return wrap(results, 'jolpica');
    } catch (_) {}

    // For historical seasons, an empty array means the driver had no starts in that season
    if (String(season) !== String(mock.SEASON_SUMMARY.season)) {
      return wrap([], 'jolpica');
    }
  }

  // Provide synthetic sample results for 2026 sample season to support real visualization
  const cal = mock.RACES.filter(r => r.status === 'completed');
  const dIdx = Math.max(0, mock.DRIVERS.findIndex(d => d.code === driverCode));
  const driverObj = mock.DRIVERS[dIdx] || mock.DRIVERS[0];
  const ptsTable = { 1: 25, 2: 18, 3: 15, 4: 12, 5: 10, 6: 8, 7: 6, 8: 4, 9: 2, 10: 1 };

  // Realistic seed-based simulation reflecting actual driver standings and race circumstances
  const results = cal.map((r, rIdx) => {
    // Unique deterministic hash for this driver + race combination
    const seed = ((rIdx + 1) * 37 + (dIdx + 1) * 73) % 100;
    
    // Rare mechanical retirement (DNF) for realism (~4.5% occurrence)
    const isDNF = seed === 13 || (seed === 77 && dIdx > 3);
    if (isDNF) {
      return {
        round: r.round,
        raceName: r.name,
        circuit: r.circuit,
        country: r.country,
        grid: Math.max(1, Math.min(20, driverObj.position + ((seed % 3) - 1))),
        position: null,
        positionText: 'DNF',
        points: 0,
        status: seed === 13 ? 'Power Unit' : 'Collision',
        fastestLap: null,
        fastestLapRank: null,
      };
    }

    // Realistic finish swing around current championship ranking
    const swing = ((seed % 7) - 3); // -3 to +3 position variance
    const pos = Math.max(1, Math.min(20, driverObj.position + swing));
    const gridSwing = ((seed % 5) - 2);
    const grid = Math.max(1, Math.min(20, pos + gridSwing));
    const pts = ptsTable[pos] || 0;

    return {
      round: r.round,
      raceName: r.name,
      circuit: r.circuit,
      country: r.country,
      grid,
      position: pos,
      positionText: String(pos),
      points: pts,
      status: 'Finished',
      fastestLap: pos === 1 ? '1:21.432' : null,
      fastestLapRank: pos === 1 ? 1 : ((seed % 10) + 2),
    };
  });

  return sample(results, 'Simulated race-by-race finishes for sample mode.');
}

/** Phase 4: Live Timing & Race Control Center Data Services */
export async function getLiveTimingSessions(year = mock.SEASON_SUMMARY.season) {
  if (isLive()) {
    try {
      const b = await backend(`/timing/sessions?year=${year}`);
      if (b && Array.isArray(b.data) && b.data.length > 0) return b;
    } catch (e) {
      console.warn(`Backend timing sessions request for year ${year} failed:`, e);
    }
    // If current year (e.g. 2026) has no OpenF1 sessions yet, attempt available historical season (2024)
    if (year !== 2024) {
      try {
        const b2024 = await backend('/timing/sessions?year=2024');
        if (b2024 && Array.isArray(b2024.data) && b2024.data.length > 0) return b2024;
      } catch (e) {
        console.warn('Fallback to 2024 sessions failed:', e);
      }
    }
    try {
      const sess = await OPENF1.sessions(year);
      if (sess?.length) return wrap(sess, 'openf1');
    } catch (e) {
      console.warn(`Direct OpenF1 sessions fetch failed for year ${year}:`, e);
    }
    throw new ApiError(`No timing sessions available for year ${year}`, { source: 'OpenF1' });
  }

  return sample([
    { sessionKey: 'sample_hungary_qual', sessionName: 'Qualifying', sessionType: 'Qualifying', circuitShort: 'Hungaroring', circuitName: 'Hungaroring', country: 'Hungary', dateStart: '2026-07-25T14:00:00Z', dateEnd: '2026-07-25T15:00:00Z', gmtOffset: '+02:00', year: 2026, status: 'Completed' },
    { sessionKey: 'sample_qatar_race', sessionName: 'Race', sessionType: 'Race', circuitShort: 'Lusail', circuitName: 'Lusail International Circuit', country: 'Qatar', dateStart: '2026-11-29T16:00:00Z', dateEnd: '2026-11-29T18:00:00Z', gmtOffset: '+03:00', year: 2026, status: 'Completed' },
    { sessionKey: 'sample_abudhabi_upcoming', sessionName: 'Race', sessionType: 'Race', circuitShort: 'Yas Marina', circuitName: 'Yas Marina Circuit', country: 'United Arab Emirates', dateStart: '2026-12-06T13:00:00Z', dateEnd: '2026-12-06T15:00:00Z', gmtOffset: '+04:00', year: 2026, status: 'Upcoming' },
    { sessionKey: 'sample_qatar_qual', sessionName: 'Qualifying', sessionType: 'Qualifying', circuitShort: 'Lusail', circuitName: 'Lusail International Circuit', country: 'Qatar', dateStart: '2026-11-28T17:00:00Z', dateEnd: '2026-11-28T18:00:00Z', gmtOffset: '+03:00', year: 2026, status: 'Completed' },
    { sessionKey: 'sample_qatar_fp2', sessionName: 'Practice 2', sessionType: 'Practice', circuitShort: 'Lusail', circuitName: 'Lusail International Circuit', country: 'Qatar', dateStart: '2026-11-27T17:00:00Z', dateEnd: '2026-11-27T18:00:00Z', gmtOffset: '+03:00', year: 2026, status: 'Completed' },
  ], 'Sample session archive for timing inspection.');
}

function getSampleTimingFeed(sessionKey) {
  if (sessionKey === 'sample_abudhabi_upcoming') {
    return sample({
      session: {
        sessionName: 'Race',
        circuitName: 'Yas Marina Circuit',
        sessionType: 'Race',
        country: 'United Arab Emirates',
        status: 'Upcoming',
        dateStart: '2026-12-06T13:00:00Z',
        dateEnd: '2026-12-06T15:00:00Z',
        gmtOffset: '+04:00',
        trackStatus: 'Unknown',
        currentLap: null,
        totalLaps: 58,
        elapsedTime: null,
        fastestDriver: null,
        fastestLapTime: null,
        airTemp: null,
        trackTemp: null,
      },
      drivers: [],
      raceControl: [],
      sectorBest: { s1: {}, s2: {}, s3: {} },
    }, 'Sample upcoming race session');
  }

  if (sessionKey === 'sample_hungary_qual') {
    const hungaryQualDrivers = [
      { code: 'NOR', name: 'Lando Norris', number: 4, teamId: 'mclaren', teamName: 'McLaren', teamColor: '#FF8000', lapTimeSec: 75.227, s1: '27.420', s2: '24.110', s3: '23.697' },
      { code: 'PIA', name: 'Oscar Piastri', number: 81, teamId: 'mclaren', teamName: 'McLaren', teamColor: '#FF8000', lapTimeSec: 75.249, s1: '27.450', s2: '24.095', s3: '23.704' },
      { code: 'VER', name: 'Max Verstappen', number: 1, teamId: 'red_bull', teamName: 'Red Bull Racing', teamColor: '#3671C6', lapTimeSec: 75.273, s1: '27.435', s2: '24.125', s3: '23.713' },
      { code: 'SAI', name: 'Carlos Sainz', number: 55, teamId: 'ferrari', teamName: 'Ferrari', teamColor: '#E8002D', lapTimeSec: 75.696, s1: '27.580', s2: '24.250', s3: '23.866' },
      { code: 'HAM', name: 'Lewis Hamilton', number: 44, teamId: 'mercedes', teamName: 'Mercedes-AMG', teamColor: '#27F4D2', lapTimeSec: 75.854, s1: '27.610', s2: '24.310', s3: '23.934' },
      { code: 'LEC', name: 'Charles Leclerc', number: 16, teamId: 'ferrari', teamName: 'Ferrari', teamColor: '#E8002D', lapTimeSec: 75.905, s1: '27.630', s2: '24.320', s3: '23.955' },
      { code: 'RUS', name: 'George Russell', number: 63, teamId: 'mercedes', teamName: 'Mercedes-AMG', teamColor: '#27F4D2', lapTimeSec: 76.024, s1: '27.690', s2: '24.380', s3: '23.954' },
      { code: 'ALO', name: 'Fernando Alonso', number: 14, teamId: 'aston_martin', teamName: 'Aston Martin', teamColor: '#229971', lapTimeSec: 76.043, s1: '27.710', s2: '24.390', s3: '23.943' },
      { code: 'STR', name: 'Lance Stroll', number: 18, teamId: 'aston_martin', teamName: 'Aston Martin', teamColor: '#229971', lapTimeSec: 76.244, s1: '27.780', s2: '24.460', s3: '24.004' },
      { code: 'TSU', name: 'Yuki Tsunoda', number: 22, teamId: 'rb', teamName: 'RB', teamColor: '#6692FF', lapTimeSec: 76.492, s1: '27.850', s2: '24.520', s3: '24.122' },
    ];

    const poleSec = hungaryQualDrivers[0].lapTimeSec;
    const drivers = hungaryQualDrivers.map((d, idx) => {
      const isPole = idx === 0;
      const gapSec = d.lapTimeSec - poleSec;
      const prevSec = idx > 0 ? d.lapTimeSec - hungaryQualDrivers[idx - 1].lapTimeSec : 0;
      return {
        position: idx + 1,
        number: d.number,
        code: d.code,
        name: d.name,
        teamId: d.teamId,
        teamName: d.teamName,
        teamColor: d.teamColor,
        lap: 18,
        lastLap: fmtLapTime(d.lapTimeSec),
        lastLapSec: d.lapTimeSec,
        s1: d.s1,
        s1Status: isPole ? 'purple' : (idx < 3 ? 'green' : 'normal'),
        s2: d.s2,
        s2Status: idx === 1 ? 'purple' : (idx < 3 ? 'green' : 'normal'),
        s3: d.s3,
        s3Status: isPole ? 'purple' : (idx < 3 ? 'green' : 'normal'),
        gap: isPole ? 'LEADER' : `+${gapSec.toFixed(3)}`,
        interval: isPole ? 'LEADER' : `+${prevSec.toFixed(3)}`,
        compound: 'S',
        tyreAge: 3,
        pitCount: 3,
        pitStatus: 'FINISHED',
        inPit: false,
        retired: false,
      };
    });

    return sample({
      session: {
        sessionName: 'Qualifying',
        circuitName: 'Hungaroring',
        sessionType: 'Qualifying',
        country: 'Hungary',
        status: 'Completed',
        dateStart: '2026-07-25T14:00:00Z',
        dateEnd: '2026-07-25T15:00:00Z',
        gmtOffset: '+02:00',
        trackStatus: 'Chequered Flag',
        trackStatusCode: '1',
        currentLap: 18,
        totalLaps: 18,
        elapsedTime: '1:00:00.000',
        fastestDriver: 'NOR',
        fastestLapTime: '1:15.227',
        airTemp: 29,
        trackTemp: 44,
        humidity: 38,
        windSpeed: 8,
      },
      drivers,
      raceControl: [
        { id: 1, time: '15:00:00', lap: 18, flag: 'CHEQUERED', message: 'CHEQUERED FLAG — Qualifying Session Finished', severity: 'info' },
        { id: 2, time: '14:58:30', lap: 17, flag: 'GREEN', message: 'TRACK CLEAR', severity: 'success' },
        { id: 3, time: '14:48:10', lap: 14, flag: 'RED', message: 'RED FLAG — Incident in Sector 2', severity: 'danger' },
      ],
      sectorBest: {
        s1: { time: '27.420', driver: 'NOR', team: 'McLaren' },
        s2: { time: '24.095', driver: 'PIA', team: 'McLaren' },
        s3: { time: '23.697', driver: 'NOR', team: 'McLaren' },
      },
    }, 'Sample Hungary Qualifying archive session');
  }

  // Realistic sample timing tower grid
  const now = new Date();
  const drivers = mock.DRIVERS.map((d, idx) => {
    const team = mock.findTeam(d.teamId);
    const isP1 = idx === 0;
    const isRetired = d.code === 'PER' || d.code === 'COL';
    const pitCount = idx % 2 === 0 ? 1 : 2;
    const compound = idx < 6 ? 'H' : (idx < 14 ? 'M' : 'S');
    const tyreAge = Math.max(2, 28 - idx);

    // Realistic sector splits
    // Session best: P1 sectors
    const baseS1 = 28.120 + idx * 0.045;
    const baseS2 = 31.840 + idx * 0.055;
    const baseS3 = 24.620 + idx * 0.040;

    const s1Status = isP1 ? 'purple' : (idx < 4 ? 'green' : 'yellow');
    const s2Status = idx === 1 ? 'purple' : (idx < 5 ? 'green' : 'yellow');
    const s3Status = idx === 2 ? 'purple' : (idx < 6 ? 'green' : 'yellow');

    const lastLapSec = isRetired ? null : (baseS1 + baseS2 + baseS3);
    const gapFromLead = isP1 ? 'LEADER' : (isRetired ? 'OUT' : `+${(idx * 1.842).toFixed(3)}s`);
    const intervalToPrev = isP1 ? '—' : (isRetired ? 'DNF' : `+${(1.200 + (idx % 3) * 0.420).toFixed(3)}s`);

    return {
      position: idx + 1,
      number: d.number,
      code: d.code,
      name: d.name,
      teamId: d.teamId,
      teamName: team.name,
      teamColor: team.color,
      lap: isRetired ? 34 : 57,
      lastLap: lastLapSec ? fmtLapTime(lastLapSec) : '—',
      lastLapSec,
      s1: isRetired ? '—' : baseS1.toFixed(3),
      s1Status,
      s2: isRetired ? '—' : baseS2.toFixed(3),
      s2Status,
      s3: isRetired ? '—' : baseS3.toFixed(3),
      s3Status,
      gap: gapFromLead,
      interval: intervalToPrev,
      compound,
      tyreAge,
      pitCount,
      pitStatus: idx === 8 ? 'IN PIT' : (isRetired ? 'RETIRED' : 'ON TRACK'),
      inPit: idx === 8,
      retired: isRetired,
    };
  });

  const sessionSummary = {
    sessionName: 'Qatar Grand Prix — Race',
    circuitName: 'Lusail International Circuit',
    sessionType: 'Race',
    trackStatus: 'Green Flag',
    trackStatusCode: '1',
    currentLap: 57,
    totalLaps: 57,
    elapsedTime: '1:24:43.208',
    remainingTime: '00:00:00',
    fastestDriver: 'NOR',
    fastestLapTime: '1:24.580',
    airTemp: 26,
    trackTemp: 31,
    humidity: 54,
    windSpeed: 14,
  };

  const raceControlEvents = [
    { id: 1, time: '17:24:43', lap: 57, flag: 'CHEQUERED', message: 'CHEQUERED FLAG — Session Finished', severity: 'info' },
    { id: 2, time: '17:18:10', lap: 53, flag: 'YELLOW', message: 'TRACK LIMITS — Turn 4: CAR 44 (HAM) Deleted lap time', severity: 'warning' },
    { id: 3, time: '17:02:40', lap: 42, flag: 'GREEN', message: 'TRACK CLEAR — Virtual Safety Car ending', severity: 'success' },
    { id: 4, time: '16:58:12', lap: 39, flag: 'VSC', message: 'VIRTUAL SAFETY CAR DEPLOYED — Car 11 (PER) stopped off track', severity: 'danger' },
    { id: 5, time: '16:57:45', lap: 38, flag: 'YELLOW', message: 'YELLOW FLAG SECTOR 2 — Car 11 (PER) off track', severity: 'warning' },
    { id: 6, time: '16:42:01', lap: 28, flag: 'INCIDENT', message: 'PIT LANE SPEEDING — Car 23 (ALB) under investigation', severity: 'warning' },
    { id: 7, time: '16:00:00', lap: 1, flag: 'GREEN', message: 'GREEN FLAG — Race Start', severity: 'success' },
  ];

  const sectorBest = {
    s1: { time: '28.120', driver: 'NOR', team: 'McLaren' },
    s2: { time: '31.840', driver: 'VER', team: 'Red Bull Racing' },
    s3: { time: '24.620', driver: 'PIA', team: 'McLaren' },
  };

  return sample({
    session: sessionSummary,
    drivers,
    raceControl: raceControlEvents,
    sectorBest,
  }, 'Sample timing feed. Times and status are simulated for demonstration.');
}

export async function getTimingFeed(sessionKey = 'sample_qatar_race', opts = {}) {
  if (isLive()) {
    if (sessionKey && /^\d+$/.test(String(sessionKey))) {
      const timeoutMs = opts?.timeoutMs ?? CONFIG.endpointTimeouts?.telemetryMs ?? 25000;
      const b = await backend(`/timing/feed?session=${sessionKey}`, { ...opts, timeoutMs });
      if (b) return b;
    }
    // If a sample session key was selected while in live mode, provide the sample feed explicitly marked as sample
    if (typeof sessionKey === 'string' && sessionKey.startsWith('sample_')) {
      return getSampleTimingFeed(sessionKey);
    }
    throw new ApiError(`Live timing feed not available for session ${sessionKey}`, { source: 'OpenF1' });
  }

  return getSampleTimingFeed(sessionKey);
}

function fmtLapTime(sec) {
  if (sec == null || isNaN(sec)) return '—';
  const m = Math.floor(sec / 60);
  const s = (sec - m * 60).toFixed(3).padStart(6, '0');
  return `${m}:${s}`;
}

/** Homepage "Race Intelligence" bundle: tyre model, strategy estimates, undercut/overcut. */
export async function getRaceIntelligence() {
  const strategies = standardStrategies();
  return sample({
    compounds: mock.COMPOUNDS,
    params: mock.STRATEGY_PARAMS,
    strategies,
    window: pitWindow('M', 'H'),
    undercut: undercutValue('M', 18),
    currentStint: { compound: 'M', age: 14 },
    curves: Object.fromEntries(Object.values(mock.COMPOUNDS).map((c) => [c.code, Array.from({ length: 40 }, (_, i) => (i + 1 <= c.maxLife + 4 ? +estimateLap(c.code, i + 1, 30).toFixed(3) : null))])),
  }, 'Estimates calculated from a simple degradation model.');
}

export function getSampleTyres(sessionKey = 'sample_qatar_race', driverCode = 'VER', compareCode = 'NOR') {
  const driversList = [
    { code: 'NOR', number: 4, name: 'Lando Norris', teamName: 'McLaren', teamColor: '#FF8000' },
    { code: 'VER', number: 1, name: 'Max Verstappen', teamName: 'Red Bull Racing', teamColor: '#3671C6' },
    { code: 'PIA', number: 81, name: 'Oscar Piastri', teamName: 'McLaren', teamColor: '#FF8000' },
    { code: 'RUS', number: 63, name: 'George Russell', teamName: 'Mercedes-AMG', teamColor: '#27F4D2' },
    { code: 'LEC', number: 16, name: 'Charles Leclerc', teamName: 'Ferrari', teamColor: '#E8002D' },
    { code: 'HAM', number: 44, name: 'Lewis Hamilton', teamName: 'Ferrari', teamColor: '#E8002D' },
    { code: 'ANT', number: 12, name: 'Kimi Antonelli', teamName: 'Mercedes-AMG', teamColor: '#27F4D2' },
    { code: 'SAI', number: 55, name: 'Carlos Sainz', teamName: 'Williams', teamColor: '#64C4FF' },
    { code: 'ALO', number: 14, name: 'Fernando Alonso', teamName: 'Aston Martin', teamColor: '#229971' },
    { code: 'ALB', number: 23, name: 'Alexander Albon', teamName: 'Williams', teamColor: '#64C4FF' },
  ];

  const compounds = [
    { compound: 'M', name: 'Medium', color: '#facc15', stintsCount: 16, driversCount: 10, totalLaps: 320, avgStintLength: 20.0 },
    { compound: 'H', name: 'Hard', color: '#e5e7eb', stintsCount: 14, driversCount: 10, totalLaps: 364, avgStintLength: 26.0 },
    { compound: 'S', name: 'Soft', color: '#ef4444', stintsCount: 6, driversCount: 5, totalLaps: 78, avgStintLength: 13.0 },
  ];

  function makeDriverSummary(d, stintsPlan, basePace = 84.5) {
    const stintDetails = [];
    const paceStints = [];
    const compoundsUsed = [];
    let currentLap = 1;

    stintsPlan.forEach((plan, sIdx) => {
      const sNo = sIdx + 1;
      const comp = plan.compound;
      const lapsCount = plan.laps;
      const sStart = currentLap;
      const sEnd = currentLap + lapsCount - 1;
      currentLap = sEnd + 1;

      if (!compoundsUsed.includes(comp)) compoundsUsed.push(comp);

      stintDetails.push({
        driverCode: d.code,
        driverNumber: d.number,
        driverName: d.name,
        teamName: d.teamName,
        teamColor: d.teamColor,
        stintNumber: sNo,
        compound: comp,
        compoundName: comp === 'S' ? 'Soft' : (comp === 'M' ? 'Medium' : 'Hard'),
        startLap: sStart,
        endLap: sEnd,
        lapsCount,
        tyreAgeAtStart: plan.tyreAge || 0,
        pitDuration: sIdx < stintsPlan.length - 1 ? 23.8 : null,
      });

      const laps = [];
      const cleanTimes = [];
      const degSlope = comp === 'S' ? 0.068 : (comp === 'M' ? 0.048 : 0.032);
      const compOffset = comp === 'S' ? -0.5 : (comp === 'M' ? 0 : 0.65);

      for (let l = sStart; l <= sEnd; l++) {
        const isPit = (l === sEnd && sIdx < stintsPlan.length - 1) || (l === sStart && sIdx > 0);
        const age = (l - sStart) + (plan.tyreAge || 0) + 1;
        let timeSec = +(basePace + compOffset + (l - sStart) * degSlope + (Math.sin(l * 0.7) * 0.15)).toFixed(3);
        let isValid = true;
        let filterReason = null;

        if (l === 1) {
          isValid = false;
          filterReason = 'Race start standing lap';
          timeSec += 18.2;
        } else if (isPit) {
          isValid = false;
          filterReason = 'Pit stop transition lap';
          timeSec += 22.0;
        } else if (l === 36) {
          isValid = false;
          filterReason = 'Pace outlier (>112% stint median / VSC / traffic)';
          timeSec += 28.0;
        } else {
          cleanTimes.push(timeSec);
        }

        laps.push({
          lap: l,
          timeSec,
          timeStr: fmtLapTime(timeSec),
          compound: comp,
          tyreAge: age,
          stintNumber: sNo,
          isValid,
          filterReason,
        });
      }

      const meanSec = cleanTimes.length ? +(cleanTimes.reduce((a, b) => a + b, 0) / cleanTimes.length).toFixed(3) : null;
      const sorted = [...cleanTimes].sort((a, b) => a - b);
      const medianSec = sorted.length ? +sorted[Math.floor(sorted.length / 2)].toFixed(3) : null;

      paceStints.push({
        stintNumber: sNo,
        compound: comp,
        compoundName: comp === 'S' ? 'Soft' : (comp === 'M' ? 'Medium' : 'Hard'),
        startLap: sStart,
        endLap: sEnd,
        totalLaps: lapsCount,
        validLaps: cleanTimes.length,
        meanLapSec: meanSec,
        meanLapStr: fmtLapTime(meanSec),
        medianLapSec: medianSec,
        medianLapStr: fmtLapTime(medianSec),
        stdDevSec: 0.38,
        consistencyCV: 0.45,
        degradationSlopeSecPerLap: degSlope,
        laps,
      });
    });

    const paceByCompound = {};
    compoundsUsed.forEach((c) => {
      const cStints = paceStints.filter((s) => s.compound === c && s.meanLapSec);
      if (cStints.length) {
        const cMean = +(cStints.reduce((a, b) => a + b.meanLapSec, 0) / cStints.length).toFixed(3);
        paceByCompound[c] = {
          compound: c,
          compoundName: c === 'S' ? 'Soft' : (c === 'M' ? 'Medium' : 'Hard'),
          color: c === 'S' ? '#ef4444' : (c === 'M' ? '#facc15' : '#e5e7eb'),
          cleanLapsCount: cStints.reduce((a, b) => a + b.validLaps, 0),
          meanLapSec: cMean,
          meanLapStr: fmtLapTime(cMean),
          medianLapSec: cMean,
          medianLapStr: fmtLapTime(cMean),
        };
      }
    });

    return {
      driverCode: d.code,
      driverNumber: d.number,
      driverName: d.name,
      teamName: d.teamName,
      teamColor: d.teamColor,
      stints: stintDetails,
      compoundsUsed,
      totalPits: stintDetails.length - 1,
      avgStintLaps: +(57 / stintDetails.length).toFixed(1),
      paceByStint: paceStints,
      paceByCompound,
      overallDegradationSecPerLap: 0.046,
    };
  }

  const allStints = [];
  driversList.forEach((d, idx) => {
    const isTwoStop = idx % 3 === 0;
    const plan = isTwoStop
      ? [{ compound: 'M', laps: 18 }, { compound: 'H', laps: 20 }, { compound: 'M', laps: 19 }]
      : [{ compound: 'M', laps: 26 }, { compound: 'H', laps: 31 }];
    const sum = makeDriverSummary(d, plan, 84.2 + idx * 0.12);
    allStints.push(...sum.stints);
  });

  const d1 = driversList.find((d) => d.code === driverCode) || driversList[0];
  const d2 = driversList.find((d) => d.code === compareCode) || (compareCode ? driversList[1] : null);

  const selSummary = makeDriverSummary(d1, [{ compound: 'M', laps: 26 }, { compound: 'H', laps: 31 }], 84.3);
  let compSummary = null;
  let compBlock = null;

  if (d2 && d2.code !== d1.code) {
    compSummary = makeDriverSummary(d2, [{ compound: 'M', laps: 22 }, { compound: 'H', laps: 35 }], 84.45);
    compBlock = {
      driver1: selSummary,
      driver2: compSummary,
      headToHead: {
        sharedCompounds: ['M', 'H'],
        compoundPaceDelta: {
          M: { compound: 'M', compoundName: 'Medium', driver1MeanSec: 84.85, driver2MeanSec: 85.02, deltaSec: -0.17, fasterDriver: d1.code },
          H: { compound: 'H', compoundName: 'Hard', driver1MeanSec: 85.42, driver2MeanSec: 85.55, deltaSec: -0.13, fasterDriver: d1.code },
        },
        pitDelta: 0,
        stintCountDelta: 0,
        degradationDeltaSecPerLap: -0.005,
      },
    };
  }

  return sample({
    sessionKey: sessionKey || 'sample_qatar_race',
    sessionName: 'Qatar Grand Prix — Race',
    sessionType: 'Race',
    circuitName: 'Lusail International Circuit',
    country: 'Qatar',
    year: 2026,
    status: 'Completed',
    compounds,
    stints: allStints,
    drivers: driversList,
    selectedDriver: selSummary,
    comparison: compBlock,
    filteringPolicy: {
      pitLaps: 'Excluded: Pit in-laps and pit out-laps include pit lane transit time and are non-representative.',
      startLap: 'Excluded: Lap 1 is excluded from pace and degradation regression due to standing start launch delay and grid bunching.',
      outlierLaps: 'Excluded: Laps exceeding 112% of the stint median lap time are filtered out as Safety Car, Virtual Safety Car, yellow flags, or severe traffic anomalies.',
      degradationThreshold: 'Requires at least 4 valid clean laps in a stint to compute a statistically defensible pace degradation slope.',
      degradationDisclaimer: 'Degradation slope represents observed lap time delta in seconds per lap over clean laps. Observed pace is influenced by tyre wear, fuel burn-off (~0.035s/lap advantage), track rubbering-in, dirty air, and driver tyre management. It does not measure physical rubber wear percentage.',
    },
  }, 'Sample tyre analysis data for inspection and testing.');
}

export async function getSessionTyres(sessionKey, driverCode = null, compareCode = null, opts = {}) {
  if (isLive()) {
    if (sessionKey && /^\d+$/.test(String(sessionKey))) {
      const q = new URLSearchParams({ session_key: String(sessionKey) });
      if (driverCode) q.set('driver', driverCode);
      if (compareCode) q.set('compare', compareCode);
      const timeoutMs = opts?.timeoutMs ?? CONFIG.endpointTimeouts?.telemetryMs ?? 25000;
      const b = await backend(`/tyres/session?${q.toString()}`, { ...opts, timeoutMs });
      if (b) return b;
    }
    if (typeof sessionKey === 'string' && sessionKey.startsWith('sample_')) {
      return getSampleTyres(sessionKey, driverCode, compareCode);
    }
    throw new ApiError(`Tyre data not available for session ${sessionKey}`, { source: 'OpenF1' });
  }
  return getSampleTyres(sessionKey, driverCode, compareCode);
}

// ---------------------------------------------------------------------------
// Phase 3: Strategy Lab API Services
// ---------------------------------------------------------------------------
async function backendPost(path, body) {
  if (!CONFIG.urls.backend) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CONFIG.timeoutMs);
  try {
    const res = await fetch(`${CONFIG.urls.backend}${path}`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let msg = `Backend responded ${res.status}`;
      try {
        const errBody = await res.json();
        if (errBody?.detail) msg = String(errBody.detail);
      } catch (_) {}
      throw new ApiError(msg, { source: 'F1 Pulse API', status: res.status });
    }
    return await res.json();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(err.name === 'AbortError' ? 'Strategy simulation timed out' : 'Could not reach F1 Pulse API', { source: 'F1 Pulse API' });
  } finally {
    clearTimeout(timer);
  }
}

function getSampleSessionStrategy(sessionKey) {
  const tyresRes = {
    sessionKey: sessionKey || 'sample_qatar_race',
    sessionName: 'Qatar Grand Prix — Race',
    sessionType: 'Race',
    circuitName: 'Lusail International Circuit',
    country: 'Qatar',
    year: 2026,
    status: 'Completed',
    raceLaps: 57,
    compoundsUsed: ['S', 'M', 'H'],
    drivers: [
      { driver_code: 'VER', driver_number: 1, driver_name: 'Max Verstappen', team_name: 'Red Bull Racing', team_color: '#3671C6' },
      { driver_code: 'NOR', driver_number: 4, driver_name: 'Lando Norris', team_name: 'McLaren', team_color: '#FF8000' },
      { driver_code: 'LEC', driver_number: 16, driver_name: 'Charles Leclerc', team_name: 'Ferrari', team_color: '#E8002D' },
      { driver_code: 'HAM', driver_number: 44, driver_name: 'Lewis Hamilton', team_name: 'Ferrari', team_color: '#E8002D' },
    ],
    driverStrategies: [
      {
        driverCode: 'VER', driverNumber: 1, driverName: 'Max Verstappen', teamName: 'Red Bull Racing', teamColor: '#3671C6',
        position: 1, status: 'Finished', totalLaps: 57, totalPits: 1, strategyType: '1-stop', compoundSequence: ['M', 'H'],
        stints: [
          { stintNumber: 1, compound: 'M', compoundName: 'Medium', startLap: 1, endLap: 26, lapsCount: 26, tyreAgeAtStart: 0, pitLap: 26, pitDuration: 21.8, meanLapSec: 84.85, meanLapStr: '1:24.850' },
          { stintNumber: 2, compound: 'H', compoundName: 'Hard', startLap: 27, endLap: 57, lapsCount: 31, tyreAgeAtStart: 0, pitLap: null, pitDuration: null, meanLapSec: 85.42, meanLapStr: '1:25.420' },
        ],
      },
      {
        driverCode: 'NOR', driverNumber: 4, driverName: 'Lando Norris', teamName: 'McLaren', teamColor: '#FF8000',
        position: 2, status: 'Finished', totalLaps: 57, totalPits: 1, strategyType: '1-stop', compoundSequence: ['M', 'H'],
        stints: [
          { stintNumber: 1, compound: 'M', compoundName: 'Medium', startLap: 1, endLap: 24, lapsCount: 24, tyreAgeAtStart: 0, pitLap: 24, pitDuration: 22.1, meanLapSec: 84.98, meanLapStr: '1:24.980' },
          { stintNumber: 2, compound: 'H', compoundName: 'Hard', startLap: 25, endLap: 57, lapsCount: 33, tyreAgeAtStart: 0, pitLap: null, pitDuration: null, meanLapSec: 85.51, meanLapStr: '1:25.510' },
        ],
      },
      {
        driverCode: 'LEC', driverNumber: 16, driverName: 'Charles Leclerc', teamName: 'Ferrari', teamColor: '#E8002D',
        position: 3, status: 'Finished', totalLaps: 57, totalPits: 2, strategyType: '2-stop', compoundSequence: ['S', 'M', 'H'],
        stints: [
          { stintNumber: 1, compound: 'S', compoundName: 'Soft', startLap: 1, endLap: 15, lapsCount: 15, tyreAgeAtStart: 0, pitLap: 15, pitDuration: 22.3, meanLapSec: 84.35, meanLapStr: '1:24.350' },
          { stintNumber: 2, compound: 'M', compoundName: 'Medium', startLap: 16, endLap: 36, lapsCount: 21, tyreAgeAtStart: 2, pitLap: 36, pitDuration: 21.9, meanLapSec: 84.90, meanLapStr: '1:24.900' },
          { stintNumber: 3, compound: 'H', compoundName: 'Hard', startLap: 37, endLap: 57, lapsCount: 21, tyreAgeAtStart: 0, pitLap: null, pitDuration: null, meanLapSec: 85.20, meanLapStr: '1:25.200' },
        ],
      },
    ],
    patternComparison: [
      { strategyType: '1-stop', pitStops: 1, driverCount: 2, drivers: ['VER', 'NOR'], commonSequences: ['M → H (2)'], avgPitDurationSec: 21.95, bestFinishPos: 1 },
      { strategyType: '2-stop', pitStops: 2, driverCount: 1, drivers: ['LEC'], commonSequences: ['S → M → H (1)'], avgPitDurationSec: 22.1, bestFinishPos: 3 },
    ],
    insights: [
      { category: 'fact', text: 'Across 3 drivers with stint records, observed stop counts were: 1-stop (2 drivers), 2-stop (1 driver).' },
      { category: 'fact', text: 'VER (P1) completed 2 stint(s) using Medium → Hard (1 pit stop).' },
      { category: 'observation', text: 'Lowest clean-lap stint mean pace (≥4 laps): LEC averaged 1:24.350 on Soft in Stint 1.' },
    ],
    pitDataAvailable: true,
    tyreDataAvailable: true,
  };
  return sample(tyresRes, 'Sample race strategy data for offline/sample mode.');
}

export async function getSessionStrategy(sessionKey, season = null, round = null, opts = {}) {
  if (isLive()) {
    if (sessionKey && /^\d+$/.test(String(sessionKey))) {
      const q = new URLSearchParams({ session_key: String(sessionKey) });
      if (season) q.set('season', String(season));
      if (round) q.set('round', String(round));
      const timeoutMs = opts?.timeoutMs ?? CONFIG.endpointTimeouts?.telemetryMs ?? 25000;
      const b = await backend(`/strategy/session?${q.toString()}`, { ...opts, timeoutMs });
      if (b) return b;
    }
    if (typeof sessionKey === 'string' && sessionKey.startsWith('sample_')) {
      return getSampleSessionStrategy(sessionKey);
    }
    throw new ApiError(`Strategy data not available for session ${sessionKey}`, { source: 'OpenF1' });
  }
  return getSampleSessionStrategy(sessionKey);
}

export async function simulateStrategy(payload) {
  if (isLive() && CONFIG.urls.backend) {
    const b = await backendPost('/strategy/simulate', payload);
    if (b) return b;
  }
  // Deterministic local fallback matching backend mathematical model if backend is unreachable or in sample mode
  const COMPOUND_NAMES = { S: 'Soft', M: 'Medium', H: 'Hard', I: 'Intermediate', W: 'Wet' };
  const OFFSETS = { S: -0.60, M: 0.00, H: 0.55, I: 4.50, W: 9.50 };
  const DEGS = { S: 0.085, M: 0.045, H: 0.022, I: 0.050, W: 0.060 };
  const OPT_LIFE = { S: 16, M: 26, H: 38, I: 28, W: 34 };
  const CLIFF = { S: 0.24, M: 0.16, H: 0.11, I: 0.17, W: 0.13 };

  const results = (payload.strategies || []).map((sim) => {
    const seq = [sim.startingCompound, ...(sim.compoundsAfterStop || [])];
    const boundaries = [];
    let cur = 1;
    (sim.pitLaps || []).forEach((p) => {
      boundaries.push([cur, p]);
      cur = p + 1;
    });
    boundaries.push([cur, sim.raceLaps]);

    const hasPace = sim.baseLapSec != null && sim.baseLapSec > 0;
    const fuelEff = sim.fuelEffectPerLap ?? 0.035;
    let totalStintTime = 0;
    let exceededCount = 0;

    const stints = boundaries.map(([sLap, eLap], idx) => {
      const comp = seq[idx] || 'M';
      const lapsCount = eLap - sLap + 1;
      const optLife = OPT_LIFE[comp] ?? 28;
      const exceedsOptimalLife = lapsCount > optLife;
      if (exceedsOptimalLife) exceededCount += 1;
      const lapTimes = [];
      let stintSum = 0;
      if (hasPace) {
        const off = sim.compoundOffsets?.[comp] ?? OFFSETS[comp] ?? 0;
        const deg = sim.degPerLap?.[comp] ?? DEGS[comp] ?? 0.04;
        const cliffDeg = CLIFF[comp] ?? 0.15;
        for (let l = sLap; l <= eLap; l++) {
          const age = l - sLap + 1;
          const cliffPen = age > optLife ? cliffDeg * (age - optLife) : 0;
          const est = +(Math.max(20, sim.baseLapSec + off + deg * (age - 1) + cliffPen - fuelEff * (l - 1))).toFixed(3);
          stintSum += est;
          lapTimes.push({ lap: l, timeSec: est });
        }
        totalStintTime += stintSum;
      }
      return {
        stintNumber: idx + 1,
        compound: comp,
        compoundName: COMPOUND_NAMES[comp] || comp,
        startLap: sLap,
        endLap: eLap,
        lapsCount,
        optimalLifeLaps: optLife,
        exceedsOptimalLife,
        estimatedStintTimeSec: hasPace ? +stintSum.toFixed(3) : null,
        avgLapSec: hasPace ? +(stintSum / lapsCount).toFixed(3) : null,
        lapTimes,
      };
    });

    const pitStops = (sim.pitLaps || []).length;
    const totalPitLossSec = +(pitStops * (sim.pitLossSec ?? 22)).toFixed(3);
    const estTotal = hasPace ? +(totalStintTime + totalPitLossSec).toFixed(3) : null;
    const usesWet = seq.some((c) => c === 'I' || c === 'W');
    const fiaTwoCompoundCompliant = usesWet || new Set(seq).size >= 2;
    const cliffRisk = exceededCount >= 2 ? 'high' : (exceededCount === 1 ? 'moderate' : 'low');
    const fmtRaceStr = (sec) => {
      if (sec == null) return null;
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = (sec % 60).toFixed(3).padStart(6, '0');
      return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
    };

    return {
      name: sim.name,
      raceLaps: sim.raceLaps,
      pitStops,
      pitLaps: [...(sim.pitLaps || [])],
      compoundSequence: seq,
      stints,
      hasPaceAssumptions: hasPace,
      totalPitLossSec,
      estimatedTotalTimeSec: estTotal,
      estimatedTotalTimeStr: fmtRaceStr(estTotal),
      deltaToFastestSec: null,
      fiaTwoCompoundCompliant,
      cliffRisk,
      formulaDescription: 'Total Time = Σ(Base + CompoundOffset + DegRate*(TyreAge-1) + CliffPenalty - FuelEffect*(Lap-1)) + (PitStops * PitLoss)',
      assumptions: [`Race distance: ${sim.raceLaps} laps; Pit-stop time loss: ${(sim.pitLossSec ?? 22).toFixed(1)}s.`],
      label: 'SIMULATED STRATEGY — NOT OFFICIAL RACE DATA',
    };
  });

  const timed = results.filter((r) => r.estimatedTotalTimeSec != null);
  let fastestStrategy = null;
  if (timed.length) {
    const fastest = timed.reduce((a, b) => (b.estimatedTotalTimeSec < a.estimatedTotalTimeSec ? b : a));
    fastestStrategy = fastest.name;
    results.forEach((r) => {
      if (r.estimatedTotalTimeSec != null) {
        r.deltaToFastestSec = +(r.estimatedTotalTimeSec - fastest.estimatedTotalTimeSec).toFixed(3);
      }
    });
  }

  const lapDeltas = [];
  let crossoverLap = null;
  if (results.length >= 2 && results[0].hasPaceAssumptions && results[1].hasPaceAssumptions) {
    const lapsA = results[0].stints.flatMap((s) => s.lapTimes.map((lt) => lt.timeSec));
    const lapsB = results[1].stints.flatMap((s) => s.lapTimes.map((lt) => lt.timeSec));
    const pitA = new Set(results[0].pitLaps || []);
    const pitB = new Set(results[1].pitLaps || []);
    const lossA = payload.strategies[0]?.pitLossSec ?? 22;
    const lossB = payload.strategies[1]?.pitLossSec ?? 22;
    const n = Math.min(lapsA.length, lapsB.length);
    let cumA = 0;
    let cumB = 0;
    let prevDiff = null;
    for (let i = 0; i < n; i++) {
      const lap = i + 1;
      cumA += lapsA[i] + (pitA.has(lap) ? lossA : 0);
      cumB += lapsB[i] + (pitB.has(lap) ? lossB : 0);
      const diff = +(cumB - cumA).toFixed(3);
      if (prevDiff != null && crossoverLap == null && ((prevDiff < 0 && diff >= 0) || (prevDiff > 0 && diff <= 0))) {
        crossoverLap = lap;
      }
      prevDiff = diff;
      lapDeltas.push({ lap, deltaBMinusA: diff, cumA: +cumA.toFixed(3), cumB: +cumB.toFixed(3) });
    }
  }

  return wrap({ results, fastestStrategy, crossoverLap, lapDeltas }, 'simulation', { note: 'SIMULATED STRATEGY — NOT OFFICIAL RACE DATA' });
}
