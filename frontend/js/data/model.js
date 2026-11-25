/**
 * F1 PULSE — Strategy estimation model.
 * Pure functions, no DOM. Everything returned from here is an ESTIMATE
 * calculated from simple degradation parameters — never real race data.
 */
import { COMPOUNDS, STRATEGY_PARAMS } from './mockData.js';

/** Estimated lap time for a compound at a given tyre age and race lap. */
export function estimateLap(compound, age, lap, { rainPenalty = 0 } = {}) {
  const c = COMPOUNDS[compound];
  const cliff = age > c.cliffAge ? 0.14 * (age - c.cliffAge) : 0;
  return STRATEGY_PARAMS.baseLapTime + c.paceOffset + c.degPerLap * age + cliff - STRATEGY_PARAMS.fuelEffectPerLap * lap + rainPenalty;
}

/** Total race time (seconds) for a list of stints [{compound,startLap,endLap}]. */
export function estimateStrategy(stints, opts = {}) {
  const pitLoss = opts.pitLoss ?? STRATEGY_PARAMS.pitLoss;
  let total = 0;
  stints.forEach((s, i) => {
    for (let lap = s.startLap; lap <= s.endLap; lap++) total += estimateLap(s.compound, lap - s.startLap + 1, lap, opts);
    if (i > 0) total += pitLoss;
  });
  return total;
}

/** Window of laps within ±1.2s of the best single pit lap for a two-compound one-stop. */
export function pitWindow(first, second, raceLaps = STRATEGY_PARAMS.raceLaps) {
  const options = [];
  const lo = Math.max(8, Math.floor(raceLaps * 0.22));
  const hi = Math.min(raceLaps - 8, Math.ceil(raceLaps * 0.62));
  for (let p = lo; p <= hi; p++) {
    const t = estimateStrategy([
      { compound: first, startLap: 1, endLap: p },
      { compound: second, startLap: p + 1, endLap: raceLaps },
    ]);
    options.push({ lap: p, time: t });
  }
  const best = options.reduce((a, b) => (b.time < a.time ? b : a));
  const inWindow = options.filter((o) => o.time - best.time <= 1.2).map((o) => o.lap);
  return { best: best.lap, from: Math.min(...inWindow), to: Math.max(...inWindow), time: best.time };
}

/** The three strategy options surfaced on the homepage. */
export function standardStrategies(raceLaps = STRATEGY_PARAMS.raceLaps) {
  const w1 = pitWindow('M', 'H', raceLaps);
  const mk = (id, label, stints) => ({ id, label, stints, time: estimateStrategy(stints) });
  const list = [
    mk('1s', 'One-stop · Medium → Hard', [
      { compound: 'M', startLap: 1, endLap: w1.best },
      { compound: 'H', startLap: w1.best + 1, endLap: raceLaps },
    ]),
    mk('2s', 'Two-stop · Soft → Medium → Hard', [
      { compound: 'S', startLap: 1, endLap: 15 },
      { compound: 'M', startLap: 16, endLap: 38 },
      { compound: 'H', startLap: 39, endLap: raceLaps },
    ]),
    mk('2s-b', 'Two-stop · Medium → Medium → Soft', [
      { compound: 'M', startLap: 1, endLap: 20 },
      { compound: 'M', startLap: 21, endLap: 40 },
      { compound: 'S', startLap: 41, endLap: raceLaps },
    ]),
  ];
  const best = Math.min(...list.map((s) => s.time));
  return list.map((s) => ({ ...s, delta: s.time - best, best: s.time === best, pitLaps: s.stints.slice(0, -1).map((st) => st.endLap) }));
}

/** Undercut / overcut value in seconds for the car chasing (positive = gain). */
export function undercutValue(compoundOld = 'M', ageOld = 18) {
  // Chaser pits a lap earlier onto the same compound: two laps of fresh-tyre pace minus the out-lap warm-up cost.
  const worn = estimateLap(compoundOld, ageOld + 1, 20);
  const fresh = estimateLap(compoundOld, 2, 20);
  const warmUp = 0.8;
  return { undercut: +(2 * (worn - fresh) - warmUp).toFixed(2), overcut: +(0.35 + COMPOUNDS[compoundOld].degPerLap * 2).toFixed(2) };
}

/** Time formatters */
export function fmtLap(sec) {
  if (sec == null || sec === '') return '–';
  if (typeof sec === 'string') {
    if (sec.includes(':')) return sec;
    sec = parseFloat(sec);
  }
  if (typeof sec !== 'number' || Number.isNaN(sec)) return '–';
  const m = Math.floor(sec / 60);
  const s = (sec - m * 60).toFixed(3).padStart(6, '0');
  return `${m}:${s}`;
}
export function fmtRace(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${h}:${String(m).padStart(2, '0')}:${s}`;
}
