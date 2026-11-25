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
  constructor(message, { source, status } = {}) { super(message); this.name = 'ApiError'; this.source = source; this.status = status; }
}

// ---------- helpers ----------
const wrap = (data, source = 'sample', extra = {}) => ({ data, meta: { source, fetchedAt: new Date().toISOString(), ...extra } });
const delay = () => new Promise((r) => { const [a, b] = CONFIG.sampleLatencyMs; setTimeout(r, a + Math.random() * (b - a)); });
const sample = async (data, note) => { await delay(); return wrap(structuredClone(data), 'sample', note ? { note } : {}); };

async function getJSON(url, source) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CONFIG.timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new ApiError(`${source} responded ${res.status}`, { source, status: res.status });
    return await res.json();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(err.name === 'AbortError' ? `${source} timed out` : `Could not reach ${source}`, { source });
  } finally { clearTimeout(timer); }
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
async function backend(path) {
  if (!CONFIG.urls.backend) return null;
  if (!isLive()) return null; // In sample mode, maintain pure sample mode

  if (inflightRequests.has(path)) {
    return inflightRequests.get(path);
  }

  const promise = (async () => {
    try {
      const res = await getJSON(`${CONFIG.urls.backend}${path}`, 'F1 Pulse backend');
      if (res && typeof res === 'object' && 'data' in res && 'meta' in res) {
        return res;
      }
      return wrap(res?.data ?? res, 'backend');
    } finally {
      inflightRequests.delete(path);
    }
  })();

  inflightRequests.set(path, promise);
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

export async function getSeasonSummary(season = mock.SEASON_SUMMARY.season) {
  const b = await backend(`/seasons/${season}/summary`);
  if (b) return b;
  if (isLive()) {
    const [ds, cs, cal] = await Promise.all([JOLPICA.driverStandings(season), JOLPICA.constructorStandings(season), JOLPICA.schedule(season)]);
    return wrap({ season, totalRaces: cal.length, completedRaces: cal.filter((r) => r.status === 'completed').length, drivers: ds.length, constructors: cs.length }, 'jolpica');
  }
  return sample({ ...mock.SEASON_SUMMARY, season });
}

export async function getDriverStandings(season = mock.SEASON_SUMMARY.season) {
  const b = await backend(`/standings/drivers?season=${season}`);
  if (b) return b;
  if (isLive()) return wrap(await JOLPICA.driverStandings(season), 'jolpica');
  return sample(mock.DRIVERS);
}

export async function getConstructorStandings(season = mock.SEASON_SUMMARY.season) {
  const b = await backend(`/standings/constructors?season=${season}`);
  if (b) return b;
  if (isLive()) return wrap(await JOLPICA.constructorStandings(season), 'jolpica');
  return sample(mock.CONSTRUCTORS);
}

export async function getCalendar(season = mock.SEASON_SUMMARY.season) {
  const b = await backend(`/calendar?season=${season}`);
  if (b) return b;
  if (isLive()) return wrap(await JOLPICA.schedule(season), 'jolpica');
  return sample(mock.RACES);
}

export async function getNextRace(season = mock.SEASON_SUMMARY.season) {
  if (isLive()) {
    const b = await backend(`/races/next?season=${season}`);
    if (b) {
      const meta = { ...b.meta };
      const disclaimer = 'Track layout geometry is schematic sample illustration.';
      meta.note = meta.note ? `${meta.note}. ${disclaimer}` : disclaimer;
      return {
        data: {
          ...mock.NEXT_RACE,
          ...b.data,
          trackPath: mock.NEXT_RACE.trackPath,
          startFinish: mock.NEXT_RACE.startFinish,
        },
        meta,
      };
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
  return sample(mock.NEXT_RACE);
}

export async function getWeatherForecast(lat, lng) {
  if (isLive()) {
    const b = await backend(`/weather?latitude=${lat}&longitude=${lng}`);
    if (b) return b;
    const j = await openMeteoForecast(lat, lng);
    const c = j.current;
    return wrap({
      now: { airTemp: Math.round(c.temperature_2m), trackTemp: null, humidity: c.relative_humidity_2m, rainProbability: j.hourly.precipitation_probability[0] ?? null, rainfall: c.precipitation, windSpeed: Math.round(c.wind_speed_10m), windDirection: c.wind_direction_10m, condition: c.precipitation > 0 ? 'Rain' : 'Dry' },
      forecast: { hours: j.hourly.time.slice(0, 24).map((t) => t.slice(11, 16)), airTemp: j.hourly.temperature_2m.slice(0, 24), trackTemp: null, rainProbability: j.hourly.precipitation_probability.slice(0, 24), windSpeed: j.hourly.wind_speed_10m.slice(0, 24) },
    }, 'open-meteo', { note: 'Track temperature is not provided by Open-Meteo.' });
  }
  return sample({ now: mock.WEATHER_NOW, forecast: mock.WEATHER_FORECAST });
}

export async function getDrivers(season = mock.SEASON_SUMMARY.season) { return getDriverStandings(season); }

/** Lap / stint / sector data for one driver. OpenF1 target: /laps + /stints?driver_number=… */
export async function getDriverRace(code, season = mock.SEASON_SUMMARY.season, sessionKey = null) {
  if (isLive()) {
    const query = sessionKey ? `?session=${sessionKey}` : `?season=${season}`;
    const b = await backend(`/drivers/${code}/race${query}`);
    if (b) return b;
    throw new ApiError(`Telemetry not available for driver ${code}${sessionKey ? ` in session ${sessionKey}` : ` in season ${season}`}`, { source: 'OpenF1' });
  }
  return sample(mock.getSampleRace(code), 'Sample lap data, not from a real session.');
}

/** Driver season race results (finishing positions, grid positions, points per race) */
export async function getDriverSeasonResults(driverCode, season = mock.SEASON_SUMMARY.season) {
  if (isLive()) {
    const b = await backend(`/drivers/${driverCode}/results?season=${season}`);
    if (b) return b;
    const results = await JOLPICA.driverResults(driverCode, season);
    if (results?.length) return wrap(results, 'jolpica');
    throw new ApiError(`No race results for ${driverCode} in ${season}`, { source: 'Jolpica' });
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
    const b = await backend(`/timing/sessions?year=${year}`);
    if (b) return b;
    const sess = await OPENF1.sessions(year);
    if (sess?.length) return wrap(sess, 'openf1');
    throw new ApiError(`No timing sessions available for year ${year}`, { source: 'OpenF1' });
  }
  return sample([
    { sessionKey: 'sample_qatar_race', sessionName: 'Race', sessionType: 'Race', circuitShort: 'Lusail', country: 'Qatar', dateStart: '2026-11-29T16:00:00Z', year: 2026, status: 'Chequered Flag' },
    { sessionKey: 'sample_qatar_qual', sessionName: 'Qualifying', sessionType: 'Qualifying', circuitShort: 'Lusail', country: 'Qatar', dateStart: '2026-11-28T17:00:00Z', year: 2026, status: 'Completed' },
    { sessionKey: 'sample_qatar_fp2', sessionName: 'Practice 2', sessionType: 'Practice', circuitShort: 'Lusail', country: 'Qatar', dateStart: '2026-11-27T17:00:00Z', year: 2026, status: 'Completed' },
  ], 'Sample session archive for timing inspection.');
}

export async function getTimingFeed(sessionKey = 'sample_qatar_race') {
  if (isLive()) {
    if (sessionKey && /^\d+$/.test(String(sessionKey))) {
      const b = await backend(`/timing/feed?session=${sessionKey}`);
      if (b) return b;
    }
    throw new ApiError(`Live timing feed not available for session ${sessionKey}`, { source: 'OpenF1' });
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
