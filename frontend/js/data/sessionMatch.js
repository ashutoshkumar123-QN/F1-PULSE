/**
 * F1 PULSE — Shared Session Matching & Latest-Request-Wins Utilities
 *
 * Ensures that race-to-OpenF1-session matching strictly respects:
 * 1. Exact meeting key when available
 * 2. Verified race event identity (year + event/circuit/locality)
 * 3. Circuit identity and normalized country
 * 4. Closely constrained schedule date matching (without cross-country/cross-year false positives)
 */

const COUNTRY_ALIASES = {
  usa: ['united states', 'usa', 'us', 'america', 'united states of america'],
  'united states': ['united states', 'usa', 'us', 'america', 'united states of america'],
  uk: ['united kingdom', 'uk', 'great britain', 'england', 'britain'],
  'united kingdom': ['united kingdom', 'uk', 'great britain', 'england', 'britain'],
  uae: ['united arab emirates', 'uae', 'abu dhabi'],
  'united arab emirates': ['united arab emirates', 'uae', 'abu dhabi'],
  netherlands: ['netherlands', 'the netherlands', 'holland'],
  'the netherlands': ['netherlands', 'the netherlands', 'holland'],
};

const CANONICAL_COUNTRY = {
  usa: 'united states',
  us: 'united states',
  america: 'united states',
  'united states of america': 'united states',
  uk: 'united kingdom',
  'great britain': 'united kingdom',
  england: 'united kingdom',
  britain: 'united kingdom',
  uae: 'united arab emirates',
  'abu dhabi': 'united arab emirates',
  'the netherlands': 'netherlands',
  holland: 'netherlands',
};

export function normalizeCountry(c) {
  const norm = String(c || '').trim().toLowerCase();
  if (!norm) return '';
  if (CANONICAL_COUNTRY[norm]) return CANONICAL_COUNTRY[norm];
  for (const [key, aliases] of Object.entries(COUNTRY_ALIASES)) {
    if (aliases.includes(norm)) return CANONICAL_COUNTRY[key] || key;
  }
  return norm;
}

function parseIsoDate(str) {
  if (!str) return null;
  const iso = String(str).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function normStr(val) {
  return String(val || '').trim().toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function strMatch(a, b) {
  const na = normStr(a);
  const nb = normStr(b);
  if (!na || !nb || na.length < 3 || nb.length < 3) return false;
  return na.includes(nb) || nb.includes(na);
}

function sessionYearOf(s) {
  if (s?.year != null && !Number.isNaN(Number(s.year))) return Number(s.year);
  if (s?.dateStart) {
    const y = Number(String(s.dateStart).slice(0, 4));
    if (!Number.isNaN(y)) return y;
  }
  return null;
}

function raceYearOf(race, expectedSeason = null) {
  if (expectedSeason != null && !Number.isNaN(Number(expectedSeason))) return Number(expectedSeason);
  if (race?.year != null && !Number.isNaN(Number(race.year))) return Number(race.year);
  if (race?.date) {
    const y = Number(String(race.date).slice(0, 4));
    if (!Number.isNaN(y)) return y;
  }
  return null;
}

function hasCountryConflict(rCountryNorm, sCountryNorm) {
  return Boolean(rCountryNorm && sCountryNorm && rCountryNorm !== sCountryNorm);
}

/**
 * Match OpenF1 sessions for a specific Grand Prix race object.
 * Returns [] if no unambiguous match exists.
 */
export function matchSessionsForRace(race, openf1Sessions, expectedSeason = null) {
  if (!race || !Array.isArray(openf1Sessions) || !openf1Sessions.length) return [];

  const targetYear = raceYearOf(race, expectedSeason);
  const rCountryNorm = normalizeCountry(race.country || race.raw?.Circuit?.Location?.country);
  const rCircuit = race.circuit || race.raw?.Circuit?.circuitName || '';
  const rName = race.name || race.raw?.raceName || '';
  const rLoc = race.raw?.locality || race.raw?.Circuit?.Location?.locality || '';
  const rDate = parseIsoDate(race.date);
  const rMeetingKey = race.meetingKey ?? race.raw?.meetingKey ?? null;

  // Enforce season year match when session year is present
  const yearFiltered = openf1Sessions.filter((s) => {
    const sy = sessionYearOf(s);
    if (targetYear != null && sy != null && sy !== targetYear) return false;
    return true;
  });
  if (!yearFiltered.length) return [];

  // Priority 1: Exact meeting key when available
  if (rMeetingKey != null) {
    const byKey = yearFiltered.filter((s) => s.meetingKey != null && String(s.meetingKey) === String(rMeetingKey));
    if (byKey.length) {
      const nonConflicting = byKey.filter((s) => !hasCountryConflict(rCountryNorm, normalizeCountry(s.country)));
      return nonConflicting.length ? nonConflicting : [];
    }
  }

  // Filter out sessions with explicit country conflict
  const countrySafe = yearFiltered.filter((s) => !hasCountryConflict(rCountryNorm, normalizeCountry(s.country)));
  if (!countrySafe.length) return [];

  // Score each session by event/circuit/country/date identity
  const scored = countrySafe.map((s) => {
    const sCountryNorm = normalizeCountry(s.country);
    const sCircuit = s.circuitName || s.circuitShort || '';
    const sLoc = s.location || '';
    const sMeetingName = s.meetingName || s.meetingOfficialName || '';

    const countryMatches = Boolean(rCountryNorm && sCountryNorm && rCountryNorm === sCountryNorm);
    const circuitMatches = strMatch(rCircuit, sCircuit) || strMatch(rCircuit, sLoc) || strMatch(rLoc, sCircuit) || strMatch(rLoc, sLoc);
    const eventMatches = strMatch(rName, sMeetingName) || strMatch(rName, sLoc) || strMatch(rName, sCircuit);

    let dateDiffDays = null;
    if (rDate && s.dateStart) {
      const sDate = parseIsoDate(s.dateStart);
      if (sDate) {
        dateDiffDays = Math.abs((rDate.getTime() - sDate.getTime()) / 86400000);
      }
    }
    const dateClose = dateDiffDays !== null && dateDiffDays <= 3;

    let score = 0;
    if (eventMatches) score += 40;
    if (circuitMatches) score += 35;
    if (countryMatches) score += 20;
    if (dateClose) score += 15;

    // Require at least one strong identity signal (event/circuit or country+date or unique country)
    const hasIdentity = eventMatches || circuitMatches || (countryMatches && (dateClose || !['united states', 'italy'].includes(rCountryNorm)));
    return { s, score, hasIdentity, eventMatches, circuitMatches, countryMatches, dateClose, dateDiffDays };
  }).filter((item) => item.hasIdentity && item.score > 0);

  if (!scored.length) return [];

  // Priority 2/3/4: pick highest-scoring tier
  const maxScore = Math.max(...scored.map((x) => x.score));
  const top = scored.filter((x) => x.score === maxScore);

  // Check if top candidates span multiple distinct meetingKeys (ambiguous)
  const distinctMeetings = [...new Set(top.map((x) => x.s.meetingKey).filter((k) => k != null))];
  if (distinctMeetings.length > 1) {
    // Try to disambiguate by closest date if available
    const withDate = top.filter((x) => x.dateDiffDays !== null);
    if (withDate.length) {
      const minDiff = Math.min(...withDate.map((x) => x.dateDiffDays));
      const closest = withDate.filter((x) => Math.abs(x.dateDiffDays - minDiff) < 0.5 && x.dateDiffDays <= 3);
      const closestMeetings = [...new Set(closest.map((x) => x.s.meetingKey).filter((k) => k != null))];
      if (closestMeetings.length === 1) {
        const mk = closestMeetings[0];
        return countrySafe.filter((s) => s.meetingKey === mk);
      }
    }
    // Still ambiguous -> do not guess
    return [];
  }

  if (distinctMeetings.length === 1) {
    const mk = distinctMeetings[0];
    return countrySafe.filter((s) => s.meetingKey === mk);
  }

  return top.map((x) => x.s);
}

/**
 * Verify that a specific sessionKey belongs to the selected Grand Prix and season.
 */
export function verifySessionBelongsToRace(sessionKey, race, openf1Sessions, expectedSeason = null) {
  if (!sessionKey || !race || !Array.isArray(openf1Sessions)) return false;
  const matched = matchSessionsForRace(race, openf1Sessions, expectedSeason);
  return matched.some((s) => String(s.sessionKey) === String(sessionKey));
}

/**
 * Monotonically increasing request tracker for latest-request-wins async handling.
 */
export function createLatestRequestTracker() {
  let latestId = 0;
  let activeContext = null;

  return {
    next(context = null) {
      latestId += 1;
      activeContext = context;
      return latestId;
    },
    isCurrent(id, context = null) {
      if (id !== latestId) return false;
      if (context && activeContext) {
        for (const key of Object.keys(context)) {
          if (context[key] !== activeContext[key]) return false;
        }
      }
      return true;
    },
    currentId() {
      return latestId;
    },
  };
}

/**
 * Pick the default Grand Prix for a season calendar:
 * 1. Race marked 'next'
 * 2. First 'upcoming' race
 * 3. Latest 'completed' race (or last race in calendar)
 */
export function pickDefaultRace(races) {
  if (!Array.isArray(races) || !races.length) return null;
  return (
    races.find((r) => r?.status === 'next')
    || races.find((r) => r?.status === 'upcoming')
    || [...races].reverse().find((r) => r?.status === 'completed')
    || races[races.length - 1]
  );
}
