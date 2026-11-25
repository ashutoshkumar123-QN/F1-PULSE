/**
 * F1 PULSE — SAMPLE DATA
 * ---------------------------------------------------------------------------
 * Everything in this file is synthetic and exists only so the UI can be built
 * and tested without a backend. It is NOT real or live race data.
 * The UI reads it exclusively through js/api.js, so swapping in real APIs
 * means changing api.js only.
 *
 * Shared data shapes (used by every page):
 *   Team        { id, name, short, color }
 *   Driver      { code, number, firstName, lastName, teamId, points, wins, podiums, positionChange }
 *   Race        { round, name, country, circuit, date, status: 'completed' | 'next' | 'upcoming' }
 *   Session     { name, start (ISO UTC) }
 *   Stint       { compound: 'S'|'M'|'H', startLap, endLap }
 *   Lap         { lap, time (s | null), compound, tyreAge, pit: boolean }
 *   Weather     { airTemp, trackTemp, humidity, rainProbability, windSpeed, windDirection, condition }
 */

// ---------- Teams ----------
export const TEAMS = [
  { id: 'mclaren', name: 'McLaren', short: 'McLaren', color: '#ff8000' },
  { id: 'mercedes', name: 'Mercedes', short: 'Mercedes', color: '#27f4d2' },
  { id: 'ferrari', name: 'Ferrari', short: 'Ferrari', color: '#e8002d' },
  { id: 'red_bull', name: 'Red Bull Racing', short: 'Red Bull', color: '#3671c6' },
  { id: 'williams', name: 'Williams', short: 'Williams', color: '#64c4ff' },
  { id: 'aston_martin', name: 'Aston Martin', short: 'Aston Martin', color: '#229971' },
  { id: 'audi', name: 'Audi', short: 'Audi', color: '#52e252' },
  { id: 'rb', name: 'Racing Bulls', short: 'Racing Bulls', color: '#6692ff' },
  { id: 'haas', name: 'Haas F1 Team', short: 'Haas', color: '#b6babd' },
  { id: 'alpine', name: 'Alpine', short: 'Alpine', color: '#ff87bc' },
  { id: 'cadillac', name: 'Cadillac', short: 'Cadillac', color: '#c9b26b' },
];

/** Aliases so API ids (Jolpica / OpenF1 names) resolve to the same team. */
const TEAM_ALIASES = {
  red_bull: 'red_bull', 'red bull racing': 'red_bull', 'red bull': 'red_bull',
  sauber: 'audi', 'kick sauber': 'audi', 'audi': 'audi',
  rb: 'rb', 'racing bulls': 'rb', alphatauri: 'rb', 'rb f1 team': 'rb',
  'haas f1 team': 'haas', 'aston martin': 'aston_martin', aston_martin: 'aston_martin',
};
export function findTeam(idOrName = '') {
  const key = String(idOrName).toLowerCase();
  const id = TEAM_ALIASES[key] || key.replace(/\s+/g, '_');
  return TEAMS.find((t) => t.id === id) || { id: key, name: idOrName || 'Unknown', short: idOrName || 'Unknown', color: '#6b7280' };
}

// ---------- Drivers (ordered by sample standings) ----------
// [code, number, first, last, teamId, points, wins, podiums, positionChange, nationality, dob]
const D = [
  ['NOR', 1, 'Lando', 'Norris', 'mclaren', 372, 6, 14, 0, 'British', '1999-11-13'],
  ['VER', 3, 'Max', 'Verstappen', 'red_bull', 359, 5, 13, 1, 'Dutch', '1997-09-30'],
  ['PIA', 81, 'Oscar', 'Piastri', 'mclaren', 341, 4, 12, -1, 'Australian', '2001-04-06'],
  ['RUS', 63, 'George', 'Russell', 'mercedes', 318, 3, 11, 0, 'British', '1998-02-15'],
  ['LEC', 16, 'Charles', 'Leclerc', 'ferrari', 286, 1, 9, 1, 'Monegasque', '1997-10-16'],
  ['HAM', 44, 'Lewis', 'Hamilton', 'ferrari', 241, 1, 6, -1, 'British', '1985-01-07'],
  ['ANT', 12, 'Kimi', 'Antonelli', 'mercedes', 214, 2, 6, 1, 'Italian', '2006-08-25'],
  ['HAD', 6, 'Isack', 'Hadjar', 'red_bull', 149, 0, 2, 0, 'French', '2004-09-28'],
  ['ALB', 23, 'Alexander', 'Albon', 'williams', 98, 0, 0, 2, 'Thai', '1996-03-23'],
  ['ALO', 14, 'Fernando', 'Alonso', 'aston_martin', 87, 0, 0, -1, 'Spanish', '1981-07-29'],
  ['SAI', 55, 'Carlos', 'Sainz', 'williams', 79, 0, 0, 0, 'Spanish', '1994-09-01'],
  ['HUL', 27, 'Nico', 'Hülkenberg', 'audi', 66, 0, 0, 1, 'German', '1987-08-19'],
  ['LAW', 30, 'Liam', 'Lawson', 'rb', 58, 0, 0, -1, 'New Zealander', '2002-02-11'],
  ['GAS', 10, 'Pierre', 'Gasly', 'alpine', 52, 0, 0, 0, 'French', '1996-02-07'],
  ['BEA', 87, 'Oliver', 'Bearman', 'haas', 47, 0, 0, 1, 'British', '2005-05-08'],
  ['OCO', 31, 'Esteban', 'Ocon', 'haas', 41, 0, 0, -1, 'French', '1996-09-17'],
  ['BOR', 5, 'Gabriel', 'Bortoleto', 'audi', 38, 0, 0, 0, 'Brazilian', '2004-10-14'],
  ['LIN', 41, 'Arvid', 'Lindblad', 'rb', 31, 0, 0, 0, 'British', '2007-08-08'],
  ['STR', 18, 'Lance', 'Stroll', 'aston_martin', 24, 0, 0, 0, 'Canadian', '1998-10-29'],
  ['COL', 43, 'Franco', 'Colapinto', 'alpine', 19, 0, 0, 0, 'Argentine', '2003-05-27'],
  ['BOT', 77, 'Valtteri', 'Bottas', 'cadillac', 11, 0, 0, 0, 'Finnish', '1989-08-28'],
  ['PER', 11, 'Sergio', 'Pérez', 'cadillac', 8, 0, 0, 0, 'Mexican', '1990-01-26'],
];

export const DRIVERS = D.map(([code, number, firstName, lastName, teamId, points, wins, podiums, positionChange, nationality, dob], i) => ({
  position: i + 1, code, number, firstName, lastName, name: `${firstName} ${lastName}`, teamId, points, wins, podiums, positionChange, nationality, dob,
}));

const teamPositionChange = { mclaren: 0, mercedes: 1, ferrari: -1, red_bull: 0, williams: 0, aston_martin: -1, audi: 1, rb: 0, haas: 0, alpine: 0, cadillac: 0 };

/** Constructor standings are derived from driver standings so both tables always agree. */
export const CONSTRUCTORS = TEAMS.map((t) => {
  const ds = DRIVERS.filter((d) => d.teamId === t.id);
  return { id: t.id, name: t.name, short: t.short, color: t.color, points: ds.reduce((s, d) => s + d.points, 0), wins: ds.reduce((s, d) => s + d.wins, 0), positionChange: teamPositionChange[t.id] || 0 };
})
  .sort((a, b) => b.points - a.points)
  .map((c, i) => ({ ...c, position: i + 1 }));

// ---------- Calendar ----------
const CAL = [
  ['Australian Grand Prix', 'Australia', 'Albert Park', '2026-03-08'],
  ['Chinese Grand Prix', 'China', 'Shanghai International Circuit', '2026-03-15'],
  ['Japanese Grand Prix', 'Japan', 'Suzuka', '2026-03-29'],
  ['Bahrain Grand Prix', 'Bahrain', 'Bahrain International Circuit', '2026-04-12'],
  ['Saudi Arabian Grand Prix', 'Saudi Arabia', 'Jeddah Corniche Circuit', '2026-04-19'],
  ['Miami Grand Prix', 'United States', 'Miami International Autodrome', '2026-05-03'],
  ['Canadian Grand Prix', 'Canada', 'Circuit Gilles Villeneuve', '2026-05-24'],
  ['Monaco Grand Prix', 'Monaco', 'Circuit de Monaco', '2026-06-07'],
  ['Barcelona-Catalunya Grand Prix', 'Spain', 'Circuit de Barcelona-Catalunya', '2026-06-14'],
  ['Austrian Grand Prix', 'Austria', 'Red Bull Ring', '2026-06-28'],
  ['British Grand Prix', 'United Kingdom', 'Silverstone Circuit', '2026-07-05'],
  ['Belgian Grand Prix', 'Belgium', 'Spa-Francorchamps', '2026-07-19'],
  ['Hungarian Grand Prix', 'Hungary', 'Hungaroring', '2026-07-26'],
  ['Dutch Grand Prix', 'Netherlands', 'Circuit Zandvoort', '2026-08-23'],
  ['Italian Grand Prix', 'Italy', 'Monza', '2026-09-06'],
  ['Spanish Grand Prix', 'Spain', 'Madring, Madrid', '2026-09-13'],
  ['Azerbaijan Grand Prix', 'Azerbaijan', 'Baku City Circuit', '2026-09-26'],
  ['Singapore Grand Prix', 'Singapore', 'Marina Bay Street Circuit', '2026-10-11'],
  ['United States Grand Prix', 'United States', 'Circuit of the Americas', '2026-10-25'],
  ['Mexico City Grand Prix', 'Mexico', 'Autódromo Hermanos Rodríguez', '2026-11-01'],
  ['São Paulo Grand Prix', 'Brazil', 'Interlagos', '2026-11-08'],
  ['Las Vegas Grand Prix', 'United States', 'Las Vegas Strip Circuit', '2026-11-21'],
  ['Qatar Grand Prix', 'Qatar', 'Lusail International Circuit', '2026-11-29'],
  ['Abu Dhabi Grand Prix', 'United Arab Emirates', 'Yas Marina Circuit', '2026-12-06'],
];
const COMPLETED = 22;
export const RACES = CAL.map(([name, country, circuit, date], i) => ({
  round: i + 1, name, country, circuit, date,
  status: i < COMPLETED ? 'completed' : i === COMPLETED ? 'next' : 'upcoming',
}));

export const SEASONS = [2026, 2025, 2024, 2023];

export const SEASON_SUMMARY = {
  season: 2026,
  totalRaces: RACES.length,
  completedRaces: COMPLETED,
  drivers: DRIVERS.length,
  constructors: TEAMS.length,
};

// ---------- Next Grand Prix ----------
export const NEXT_RACE = {
  round: 23,
  name: 'Qatar Grand Prix',
  country: 'Qatar',
  circuit: 'Lusail International Circuit',
  locality: 'Lusail',
  lat: 25.49, lng: 51.4542,
  timezone: 'Asia/Qatar',
  lengthKm: 5.419,
  laps: 57,
  raceDate: '2026-11-29T16:00:00Z',
  // Indicative times for layout purposes only
  sessions: [
    { name: 'Practice 1', start: '2026-11-27T13:30:00Z' },
    { name: 'Practice 2', start: '2026-11-27T17:00:00Z' },
    { name: 'Practice 3', start: '2026-11-28T13:30:00Z' },
    { name: 'Qualifying', start: '2026-11-28T17:00:00Z' },
    { name: 'Race', start: '2026-11-29T16:00:00Z' },
  ],
  /** Schematic (not to scale) circuit outline, 400×300 viewBox. */
  trackPath: 'M70 210 L70 120 Q70 80 108 78 L196 74 Q230 72 242 98 L252 126 Q262 150 290 150 L330 150 Q362 152 362 184 Q362 214 332 222 L250 234 Q222 238 214 214 Q208 196 186 200 L158 214 Q138 240 108 240 Q70 240 70 210 Z',
  startFinish: { x: 70, y: 168 },
};

// ---------- Weather ----------
export const WEATHER_NOW = {
  airTemp: 26, trackTemp: 31, humidity: 54, rainProbability: 12, rainfall: 0,
  windSpeed: 14, windDirection: 320, condition: 'Clear', pressure: 1011,
};
export const WEATHER_FORECAST = {
  // Hourly samples across the race weekend (local time)
  hours: ['Fri 16:00', 'Fri 20:00', 'Sat 16:00', 'Sat 20:00', 'Sun 16:00', 'Sun 19:00', 'Sun 22:00'],
  airTemp: [28, 25, 27, 24, 26, 24, 22],
  trackTemp: [38, 30, 36, 29, 34, 31, 26],
  rainProbability: [4, 6, 8, 14, 12, 15, 22],
  windSpeed: [12, 14, 16, 18, 14, 13, 10],
};

// ---------- Tyres & strategy model parameters ----------
export const COMPOUNDS = {
  S: { code: 'S', name: 'Soft', color: '#ef4444', paceOffset: -0.75, degPerLap: 0.095, cliffAge: 16, maxLife: 22 },
  M: { code: 'M', name: 'Medium', color: '#facc15', paceOffset: 0, degPerLap: 0.058, cliffAge: 27, maxLife: 34 },
  H: { code: 'H', name: 'Hard', color: '#e5e7eb', paceOffset: 0.62, degPerLap: 0.036, cliffAge: 38, maxLife: 46 },
};
export const STRATEGY_PARAMS = { baseLapTime: 83.4, fuelEffectPerLap: 0.032, pitLoss: 21.4, raceLaps: 57 };

// ---------- Deterministic lap generator ----------
function hash(str) { let h = 2166136261; for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const TEMPLATES = {
  A: [['M', 1, 26], ['H', 27, 57]],
  B: [['S', 1, 14], ['M', 15, 37], ['H', 38, 57]],
  C: [['H', 1, 24], ['M', 25, 57]],
  D: [['M', 1, 19], ['M', 20, 38], ['S', 39, 57]],
};
const FIXED = { NOR: 'A', VER: 'B', PIA: 'A', RUS: 'C', LEC: 'B', HAM: 'A', ANT: 'C' };

export function getSampleRace(code) {
  const idx = Math.max(0, DRIVERS.findIndex((d) => d.code === code));
  const rnd = mulberry32(hash(code));
  const tplKey = FIXED[code] || Object.keys(TEMPLATES)[hash(code) % 4];
  const stints = TEMPLATES[tplKey].map(([compound, startLap, endLap]) => ({ compound, startLap, endLap }));
  const paceOffset = idx * 0.06 + (rnd() - 0.5) * 0.1;
  const laps = [];
  stints.forEach((s, si) => {
    const c = COMPOUNDS[s.compound];
    for (let lap = s.startLap; lap <= s.endLap; lap++) {
      const age = lap - s.startLap + 1;
      const cliff = age > c.cliffAge ? 0.14 * (age - c.cliffAge) : 0;
      const isPit = (lap === s.endLap && si < stints.length - 1) || (lap === s.startLap && si > 0);
      const t = STRATEGY_PARAMS.baseLapTime + paceOffset + c.paceOffset + c.degPerLap * age + cliff - STRATEGY_PARAMS.fuelEffectPerLap * lap + (rnd() - 0.5) * 0.36 + (lap === 1 ? 2.1 : 0);
      laps.push({ lap, time: isPit ? null : +t.toFixed(3), compound: s.compound, tyreAge: age, pit: isPit });
    }
  });
  const valid = laps.filter((l) => l.time && l.lap > 1);
  const times = valid.map((l) => l.time);
  // Sector averages split the average lap, so S1 + S2 + S3 always equals the average lap time
  const base = [27.62, 31.38, 24.4];
  const shares = base.map((b) => (b / 83.4) * (1 + (rnd() - 0.5) * 0.007));
  const shareSum = shares.reduce((a, b) => a + b, 0);
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  // Consistency: spread of fuel-and-tyre-corrected pace
  const resid = valid.map((l) => l.time + STRATEGY_PARAMS.fuelEffectPerLap * l.lap - COMPOUNDS[l.compound].degPerLap * l.tyreAge - COMPOUNDS[l.compound].paceOffset);
  const mean = resid.reduce((a, b) => a + b, 0) / resid.length;
  const sd = Math.sqrt(resid.reduce((a, b) => a + (b - mean) ** 2, 0) / resid.length);
  return {
    code, laps, stints,
    averageLap: avg,
    fastestLap: Math.min(...times),
    sectorAverages: shares.map((sh) => (sh / shareSum) * avg),
    consistency: +((sd / mean) * 100).toFixed(2),
  };
}
