"""
F1 PULSE Backend — Strategy Lab Service.
Reconstructs actual race strategies from OpenF1 & Jolpica F1, compares pit-stop
patterns, generates strictly factual insights, and runs validated strategy simulations.
"""
from __future__ import annotations

import statistics
from typing import Any, Optional

from fastapi import HTTPException

from cache import cache
from config import get_settings
from models.schemas import (
    DriverStrategyProfile,
    SessionStrategyData,
    SimulatedStintResult,
    SimulatedStrategyResult,
    StrategyInsight,
    StrategyPatternSummary,
    StrategySimulateRequest,
    StrategySimulateResponseData,
    StrategySimInput,
    StrategyStint,
)
from services import jolpica, openf1

VALID_COMPOUNDS = {"S", "M", "H", "I", "W"}

COMPOUND_NAMES = {
    "S": "Soft",
    "M": "Medium",
    "H": "Hard",
    "I": "Intermediate",
    "W": "Wet",
    "?": "Unknown",
}

DEFAULT_COMPOUND_OFFSETS = {
    "S": -0.60,
    "M": 0.00,
    "H": 0.55,
    "I": 4.50,
    "W": 9.50,
}

DEFAULT_DEG_PER_LAP = {
    "S": 0.085,
    "M": 0.045,
    "H": 0.022,
    "I": 0.050,
    "W": 0.060,
}

OPTIMAL_LIFE_LAPS = {
    "S": 16,
    "M": 26,
    "H": 38,
    "I": 28,
    "W": 34,
}

CLIFF_DEG_PER_LAP = {
    "S": 0.24,
    "M": 0.16,
    "H": 0.11,
    "I": 0.17,
    "W": 0.13,
}

CIRCUIT_PROFILES: dict[str, dict[str, Any]] = {
    "lusail": {"raceLaps": 57, "typicalPitLossSec": 24.5, "baseLapSec": 84.4},
    "yas marina": {"raceLaps": 58, "typicalPitLossSec": 21.8, "baseLapSec": 87.2},
    "las vegas": {"raceLaps": 50, "typicalPitLossSec": 21.2, "baseLapSec": 95.8},
    "sakhir": {"raceLaps": 57, "typicalPitLossSec": 23.2, "baseLapSec": 93.4},
    "bahrain": {"raceLaps": 57, "typicalPitLossSec": 23.2, "baseLapSec": 93.4},
    "silverstone": {"raceLaps": 52, "typicalPitLossSec": 20.5, "baseLapSec": 89.6},
    "melbourne": {"raceLaps": 58, "typicalPitLossSec": 20.8, "baseLapSec": 80.5},
    "albert park": {"raceLaps": 58, "typicalPitLossSec": 20.8, "baseLapSec": 80.5},
    "monza": {"raceLaps": 53, "typicalPitLossSec": 24.0, "baseLapSec": 82.1},
    "spa": {"raceLaps": 44, "typicalPitLossSec": 22.8, "baseLapSec": 106.4},
    "suzuka": {"raceLaps": 53, "typicalPitLossSec": 22.5, "baseLapSec": 93.2},
    "interlagos": {"raceLaps": 71, "typicalPitLossSec": 21.4, "baseLapSec": 72.8},
}


def _find_circuit_profile(circuit_name: str, country: str = "") -> Optional[dict[str, Any]]:
    candidates = [c.strip().lower() for c in (circuit_name, country) if c]
    for cand in candidates:
        for key, prof in CIRCUIT_PROFILES.items():
            if key in cand or cand in key:
                return prof
    return None


def _fmt_race_time(seconds: float) -> str:
    h = int(seconds // 3600)
    m = int((seconds % 3600) // 60)
    s = seconds % 60
    if h > 0:
        return f"{h}:{m:02d}:{s:06.3f}"
    return f"{m}:{s:06.3f}"


def _fmt_lap_time(seconds: Optional[float]) -> Optional[str]:
    if seconds is None:
        return None
    m = int(seconds // 60)
    s = seconds - m * 60
    return f"{m}:{s:06.3f}"


async def _get_jolpica_positions(season: int, round_num: int) -> dict[str, tuple[Optional[int], str]]:
    """
    Optional enrichment: fetch finishing position and status for a specific race
    from Jolpica F1. Never fails the strategy endpoint if unavailable.
    """
    cache_key = f"jolpica:race_positions:{season}:{round_num}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    pos_map: dict[str, tuple[Optional[int], str]] = {}
    try:
        data = await jolpica._get(f"/{season}/{round_num}/results")
        races = data.get("MRData", {}).get("RaceTable", {}).get("Races", [])
        if races:
            for res in races[0].get("Results", []):
                drv = res.get("Driver", {})
                code = (drv.get("code") or "").upper()
                if not code:
                    continue
                pos_text = res.get("positionText", "")
                pos = int(res["position"]) if res.get("position") and pos_text.isdigit() else None
                status = res.get("status", "")
                pos_map[code] = (pos, status)
        if pos_map:
            await cache.set(cache_key, pos_map, get_settings().ttl_results)
    except Exception:
        pass
    return pos_map


async def get_session_strategy(
    session_key: int,
    season: Optional[int] = None,
    round_num: Optional[int] = None,
) -> tuple[SessionStrategyData, Optional[str]]:
    """
    Reconstruct historical/live race strategies for all drivers in an OpenF1 session.
    Reuses OpenF1 session tyre analysis, caching, rate limiting, and single-flight.
    """
    cache_key = f"strategy:session:{session_key}:{season or 'none'}:{round_num or 'none'}"
    cfg = get_settings()

    cached = await cache.get(cache_key)
    if cached is not None:
        if isinstance(cached, tuple):
            return cached
        return cached, None

    # Reuse Tyre Analysis service (already fetches & caches /sessions, /drivers, /stints, /laps, /pit)
    tyre_data, partial_note = await openf1.get_session_tyre_analysis(session_key=session_key)

    # Also read cached laps (no extra upstream hit) only when stints exist and session is not Upcoming
    laps_by_driver_num: dict[int, dict[int, float]] = {}
    if tyre_data.status != "Upcoming" and tyre_data.stints:
        try:
            laps_raw = await openf1.get_session_laps(session_key)
            for lap_row in laps_raw:
                dnum = lap_row.get("driver_number")
                lnum = lap_row.get("lap_number")
                dur = lap_row.get("lap_duration")
                if dnum is None or lnum is None or dur is None or dur <= 0:
                    continue
                if lap_row.get("is_pit_out_lap") or lnum == 1:
                    continue
                laps_by_driver_num.setdefault(int(dnum), {})[int(lnum)] = float(dur)
        except Exception:
            pass

    # Optional Jolpica position enrichment
    pos_map: dict[str, tuple[Optional[int], str]] = {}
    if season is not None and round_num is not None:
        pos_map = await _get_jolpica_positions(season, round_num)

    # Group stints by driver
    stints_by_driver: dict[str, list[Any]] = {}
    max_lap_seen = 0
    pit_data_available = False

    for st in tyre_data.stints:
        stints_by_driver.setdefault(st.driverCode, []).append(st)
        if st.endLap and st.endLap > max_lap_seen:
            max_lap_seen = st.endLap
        if st.pitDuration is not None:
            pit_data_available = True

    driver_meta_by_code: dict[str, dict[str, Any]] = {}
    for d in tyre_data.drivers:
        code = (d.get("driver_code") or d.get("code") or "").upper()
        if code:
            driver_meta_by_code[code] = d

    driver_strategies: list[DriverStrategyProfile] = []

    for code, raw_stints in stints_by_driver.items():
        raw_stints.sort(key=lambda s: (s.stintNumber, s.startLap))
        meta = driver_meta_by_code.get(code, {})
        dnum = raw_stints[0].driverNumber if raw_stints else int(meta.get("driver_number", 0))
        dname = raw_stints[0].driverName if raw_stints else meta.get("driver_name", code)
        tname = raw_stints[0].teamName if raw_stints else meta.get("team_name", "Unknown Team")
        tcolor = raw_stints[0].teamColor if raw_stints else meta.get("team_color", "#9ca3af")

        drv_laps = laps_by_driver_num.get(dnum, {})
        stint_models: list[StrategyStint] = []
        comp_seq: list[str] = []

        for idx, st in enumerate(raw_stints):
            comp_seq.append(st.compound)
            # Compute clean stint mean lap time (excluding >112% median outliers)
            stint_lap_secs = [
                drv_laps[l]
                for l in range(st.startLap, st.endLap + 1)
                if l in drv_laps
            ]
            mean_sec: Optional[float] = None
            if stint_lap_secs:
                med = statistics.median(stint_lap_secs)
                clean = [t for t in stint_lap_secs if t <= med * 1.12]
                if clean:
                    mean_sec = round(statistics.mean(clean), 3)

            # Pit stop occurs at the end of a stint (except the final stint)
            pit_lap = st.endLap if idx < len(raw_stints) - 1 else None
            if pit_lap is not None and st.pitDuration is not None:
                pit_data_available = True

            stint_models.append(
                StrategyStint(
                    stintNumber=st.stintNumber,
                    compound=st.compound,
                    compoundName=st.compoundName,
                    startLap=st.startLap,
                    endLap=st.endLap,
                    lapsCount=st.lapsCount,
                    tyreAgeAtStart=st.tyreAgeAtStart,
                    pitLap=pit_lap,
                    pitDuration=st.pitDuration,
                    meanLapSec=mean_sec,
                    meanLapStr=_fmt_lap_time(mean_sec),
                )
            )

        total_pits = max(0, len(stint_models) - 1)
        total_laps = sum(s.lapsCount for s in stint_models)
        pos, race_status = pos_map.get(code, (None, None))

        driver_strategies.append(
            DriverStrategyProfile(
                driverCode=code,
                driverNumber=dnum,
                driverName=dname,
                teamName=tname,
                teamColor=tcolor,
                position=pos,
                status=race_status,
                totalLaps=total_laps,
                totalPits=total_pits,
                strategyType=f"{total_pits}-stop",
                compoundSequence=comp_seq,
                stints=stint_models,
            )
        )

    # Sort by finishing position if available, else total laps descending then driver code
    driver_strategies.sort(
        key=lambda x: (
            x.position if x.position is not None else 999,
            -x.totalLaps,
            x.driverCode,
        )
    )

    # Group by pit-stop pattern (0-stop, 1-stop, 2-stop, 3-stop, ...)
    pattern_groups: dict[int, list[DriverStrategyProfile]] = {}
    for dp in driver_strategies:
        pattern_groups.setdefault(dp.totalPits, []).append(dp)

    pattern_comparison: list[StrategyPatternSummary] = []
    for pits_count in sorted(pattern_groups.keys()):
        group = pattern_groups[pits_count]
        seq_counts: dict[str, int] = {}
        pit_durs: list[float] = []
        positions: list[int] = []

        for dp in group:
            seq_str = " → ".join(dp.compoundSequence)
            if seq_str:
                seq_counts[seq_str] = seq_counts.get(seq_str, 0) + 1
            for st in dp.stints:
                if st.pitDuration is not None and st.pitDuration > 0:
                    pit_durs.append(st.pitDuration)
            if dp.position is not None:
                positions.append(dp.position)

        top_sequences = [
            f"{seq} ({cnt})"
            for seq, cnt in sorted(seq_counts.items(), key=lambda kv: -kv[1])[:4]
        ]

        pattern_comparison.append(
            StrategyPatternSummary(
                strategyType=f"{pits_count}-stop",
                pitStops=pits_count,
                driverCount=len(group),
                drivers=[dp.driverCode for dp in group],
                commonSequences=top_sequences,
                avgPitDurationSec=round(statistics.mean(pit_durs), 2) if pit_durs else None,
                bestFinishPos=min(positions) if positions else None,
            )
        )

    # Generate strictly factual observations supported by underlying data
    insights: list[StrategyInsight] = []
    if driver_strategies:
        if pattern_comparison:
            pattern_parts = [f"{p.strategyType} ({p.driverCount} drivers)" for p in pattern_comparison]
            insights.append(
                StrategyInsight(
                    category="fact",
                    text=f"Across {len(driver_strategies)} drivers with stint records, observed stop counts were: {', '.join(pattern_parts)}.",
                )
            )

        lead = driver_strategies[0]
        if lead.compoundSequence:
            seq_names = [COMPOUND_NAMES.get(c, c) for c in lead.compoundSequence]
            pos_note = f" (P{lead.position})" if lead.position is not None else ""
            insights.append(
                StrategyInsight(
                    category="fact",
                    text=f"{lead.driverCode}{pos_note} completed {len(lead.stints)} stint(s) using {' → '.join(seq_names)} ({lead.totalPits} pit stop(s)).",
                )
            )

        # Longest stint fact
        all_stints_with_drv = [
            (dp.driverCode, st)
            for dp in driver_strategies
            for st in dp.stints
            if st.lapsCount > 0 and st.compound != "?"
        ]
        if all_stints_with_drv:
            longest_drv, longest_st = max(all_stints_with_drv, key=lambda item: item[1].lapsCount)
            insights.append(
                StrategyInsight(
                    category="fact",
                    text=f"Longest recorded stint: {longest_drv} ran {longest_st.lapsCount} laps on {longest_st.compoundName} (Laps {longest_st.startLap}–{longest_st.endLap}).",
                )
            )

        # Fastest clean-lap stint mean observation
        stints_with_pace = [
            (dp.driverCode, st)
            for dp in driver_strategies
            for st in dp.stints
            if st.meanLapSec is not None and st.lapsCount >= 4
        ]
        if stints_with_pace:
            fastest_drv, fastest_st = min(stints_with_pace, key=lambda item: item[1].meanLapSec or 9999.0)
            insights.append(
                StrategyInsight(
                    category="observation",
                    text=f"Lowest clean-lap stint mean pace (≥4 laps): {fastest_drv} averaged {fastest_st.meanLapStr} on {fastest_st.compoundName} in Stint {fastest_st.stintNumber}.",
                )
            )

    compounds_used = [c.compound for c in tyre_data.compounds]
    c_prof = _find_circuit_profile(tyre_data.circuitName, tyre_data.country)

    payload = SessionStrategyData(
        sessionKey=tyre_data.sessionKey,
        meetingKey=tyre_data.meetingKey,
        sessionName=tyre_data.sessionName,
        sessionType=tyre_data.sessionType,
        circuitName=tyre_data.circuitName,
        country=tyre_data.country,
        year=tyre_data.year,
        status=tyre_data.status,
        dateStart=tyre_data.dateStart,
        dateEnd=tyre_data.dateEnd,
        gmtOffset=tyre_data.gmtOffset,
        raceLaps=max_lap_seen if max_lap_seen > 0 else (c_prof["raceLaps"] if c_prof else None),
        typicalPitLossSec=c_prof["typicalPitLossSec"] if c_prof else None,
        typicalBaseLapSec=c_prof["baseLapSec"] if c_prof else None,
        compoundsUsed=compounds_used,
        drivers=tyre_data.drivers,
        driverStrategies=driver_strategies,
        patternComparison=pattern_comparison,
        insights=insights,
        pitDataAvailable=pit_data_available,
        tyreDataAvailable=len(driver_strategies) > 0,
    )

    is_clean = not (partial_note and "Partial tyre data" in partial_note)
    if is_clean:
        ttl = cfg.ttl_results if tyre_data.status == "Completed" else cfg.ttl_timing_live
        await cache.set(cache_key, (payload, partial_note), ttl)

    return payload, partial_note


def _validate_sim_input(sim: StrategySimInput) -> None:
    if sim.raceLaps < 1 or sim.raceLaps > 120:
        raise HTTPException(status_code=422, detail=f"Invalid race distance ({sim.raceLaps} laps). Must be between 1 and 120.")

    start_comp = sim.startingCompound.strip().upper()
    if start_comp not in VALID_COMPOUNDS:
        raise HTTPException(status_code=422, detail=f"Invalid starting compound '{sim.startingCompound}'. Must be one of S, M, H, I, W.")

    if len(sim.pitLaps) != len(sim.compoundsAfterStop):
        raise HTTPException(
            status_code=422,
            detail=f"Strategy '{sim.name}': number of pit laps ({len(sim.pitLaps)}) must match compoundsAfterStop ({len(sim.compoundsAfterStop)}).",
        )

    if sim.pitLossSec < 0 or sim.pitLossSec > 120:
        raise HTTPException(status_code=422, detail=f"Invalid pit-stop time loss ({sim.pitLossSec}s). Must be between 0 and 120s.")

    if sim.baseLapSec is not None and (sim.baseLapSec <= 20.0 or sim.baseLapSec >= 300.0):
        raise HTTPException(status_code=422, detail=f"Invalid base lap time ({sim.baseLapSec}s). Must be between 20s and 300s.")

    prev_lap = 0
    for lap in sim.pitLaps:
        if lap < 1 or lap >= sim.raceLaps:
            raise HTTPException(
                status_code=422,
                detail=f"Strategy '{sim.name}': pit-stop lap {lap} is invalid for a {sim.raceLaps}-lap race (must be between 1 and {sim.raceLaps - 1}).",
            )
        if lap <= prev_lap:
            raise HTTPException(
                status_code=422,
                detail=f"Strategy '{sim.name}': pit-stop laps must be strictly increasing without duplicates ({sim.pitLaps}).",
            )
        prev_lap = lap

    for comp in sim.compoundsAfterStop:
        if comp.strip().upper() not in VALID_COMPOUNDS:
            raise HTTPException(status_code=422, detail=f"Invalid compound '{comp}' after pit stop.")


def simulate_strategies(req: StrategySimulateRequest) -> StrategySimulateResponseData:
    """
    Simulate 1 to 4 hypothetical race strategies using a documented linear
    degradation + fuel burn-off model when baseLapSec is provided, or compute
    stint lengths & compound sequences without fabricating times when pace
    assumptions are omitted.
    """
    if not req.strategies or len(req.strategies) > 4:
        raise HTTPException(status_code=422, detail="Provide between 1 and 4 strategies to simulate.")

    results: list[SimulatedStrategyResult] = []

    for sim in req.strategies:
        _validate_sim_input(sim)

        start_comp = sim.startingCompound.strip().upper()
        after_comps = [c.strip().upper() for c in sim.compoundsAfterStop]
        compound_seq = [start_comp] + after_comps

        # Build stint lap boundaries
        boundaries: list[tuple[int, int]] = []
        cur_start = 1
        for pit_lap in sim.pitLaps:
            boundaries.append((cur_start, pit_lap))
            cur_start = pit_lap + 1
        boundaries.append((cur_start, sim.raceLaps))

        has_pace = sim.baseLapSec is not None and sim.baseLapSec > 0
        offsets = {**DEFAULT_COMPOUND_OFFSETS, **(sim.compoundOffsets or {})}
        degs = {**DEFAULT_DEG_PER_LAP, **(sim.degPerLap or {})}
        fuel_eff = sim.fuelEffectPerLap

        stint_results: list[SimulatedStintResult] = []
        total_stint_time = 0.0
        exceeded_stints = 0
        cum_by_lap: list[float] = []
        running_cum = 0.0
        pit_lap_set = set(sim.pitLaps)

        for idx, ((s_lap, e_lap), comp) in enumerate(zip(boundaries, compound_seq), start=1):
            laps_count = e_lap - s_lap + 1
            opt_life = OPTIMAL_LIFE_LAPS.get(comp, 28)
            exceeds = laps_count > opt_life
            if exceeds:
                exceeded_stints += 1

            lap_times: list[dict[str, Any]] = []
            stint_time: Optional[float] = None
            avg_lap: Optional[float] = None

            if has_pace and sim.baseLapSec is not None:
                c_off = float(offsets.get(comp, 0.0))
                c_deg = float(degs.get(comp, 0.04))
                c_cliff = float(CLIFF_DEG_PER_LAP.get(comp, 0.15))
                stint_sum = 0.0
                for lap_num in range(s_lap, e_lap + 1):
                    tyre_age = lap_num - s_lap + 1
                    cliff_pen = c_cliff * (tyre_age - opt_life) if tyre_age > opt_life else 0.0
                    est = sim.baseLapSec + c_off + c_deg * (tyre_age - 1) + cliff_pen - fuel_eff * (lap_num - 1)
                    est = round(max(20.0, est), 3)
                    stint_sum += est
                    running_cum += est
                    if lap_num in pit_lap_set:
                        running_cum += sim.pitLossSec
                    cum_by_lap.append(round(running_cum, 3))
                    lap_times.append({"lap": lap_num, "timeSec": est})
                stint_time = round(stint_sum, 3)
                avg_lap = round(stint_sum / laps_count, 3)
                total_stint_time += stint_sum

            stint_results.append(
                SimulatedStintResult(
                    stintNumber=idx,
                    compound=comp,
                    compoundName=COMPOUND_NAMES.get(comp, comp),
                    startLap=s_lap,
                    endLap=e_lap,
                    lapsCount=laps_count,
                    optimalLifeLaps=opt_life,
                    exceedsOptimalLife=exceeds,
                    estimatedStintTimeSec=stint_time,
                    avgLapSec=avg_lap,
                    lapTimes=lap_times,
                )
            )

        pit_stops = len(sim.pitLaps)
        total_pit_loss = round(pit_stops * sim.pitLossSec, 3)
        est_total = round(total_stint_time + total_pit_loss, 3) if has_pace else None
        est_total_str = _fmt_race_time(est_total) if est_total is not None else None

        uses_wet = any(c in ("I", "W") for c in compound_seq)
        fia_compliant = uses_wet or len(set(compound_seq)) >= 2
        cliff_risk = "high" if exceeded_stints >= 2 else ("moderate" if exceeded_stints == 1 else "low")

        assumptions = [
            f"Race distance: {sim.raceLaps} laps; Pit-stop time loss: {sim.pitLossSec:.1f}s per stop.",
        ]
        if has_pace and sim.baseLapSec is not None:
            assumptions.extend([
                f"Base lap time (Medium, fresh, lap 1): {_fmt_lap_time(sim.baseLapSec)} ({sim.baseLapSec:.3f}s).",
                f"Compound offsets (s): S={offsets['S']:+.2f}, M={offsets['M']:+.2f}, H={offsets['H']:+.2f}.",
                f"Linear degradation (s/lap) + cliff penalty beyond optimal stint life (S:{OPTIMAL_LIFE_LAPS['S']}L, M:{OPTIMAL_LIFE_LAPS['M']}L, H:{OPTIMAL_LIFE_LAPS['H']}L).",
                f"Fuel burn-off gain: {fuel_eff:.3f}s/lap faster across race distance.",
            ])
        else:
            assumptions.append("No base lap pace supplied: stint lengths and sequences computed without estimated race time.")

        results.append(
            SimulatedStrategyResult(
                name=sim.name,
                raceLaps=sim.raceLaps,
                pitStops=pit_stops,
                pitLaps=list(sim.pitLaps),
                compoundSequence=compound_seq,
                stints=stint_results,
                hasPaceAssumptions=has_pace,
                totalPitLossSec=total_pit_loss,
                estimatedTotalTimeSec=est_total,
                estimatedTotalTimeStr=est_total_str,
                fiaTwoCompoundCompliant=fia_compliant,
                cliffRisk=cliff_risk,
                formulaDescription="Total Time = Σ(Base + CompoundOffset + DegRate*(TyreAge-1) + CliffPenalty - FuelEffect*(Lap-1)) + (PitStops * PitLoss)",
                assumptions=assumptions,
            )
        )

    # Compute relative deltas across strategies that have estimatedTotalTimeSec
    timed = [r for r in results if r.estimatedTotalTimeSec is not None]
    fastest_name: Optional[str] = None
    if timed:
        fastest = min(timed, key=lambda r: r.estimatedTotalTimeSec or 1e12)
        fastest_name = fastest.name
        min_time = fastest.estimatedTotalTimeSec or 0.0
        for r in results:
            if r.estimatedTotalTimeSec is not None:
                r.deltaToFastestSec = round(r.estimatedTotalTimeSec - min_time, 3)

    # Compute lap-by-lap cumulative gap (Strategy B - Strategy A) and crossover lap when >= 2 timed strategies
    lap_deltas: list[dict[str, Any]] = []
    crossover_lap: Optional[int] = None
    if len(results) >= 2 and results[0].hasPaceAssumptions and results[1].hasPaceAssumptions:
        laps_a = [pt["timeSec"] for st in results[0].stints for pt in st.lapTimes]
        laps_b = [pt["timeSec"] for st in results[1].stints for pt in st.lapTimes]
        pit_a = set(results[0].pitLaps)
        pit_b = set(results[1].pitLaps)
        pit_loss_a = req.strategies[0].pitLossSec
        pit_loss_b = req.strategies[1].pitLossSec
        n_laps = min(len(laps_a), len(laps_b))
        cum_a = 0.0
        cum_b = 0.0
        prev_diff: Optional[float] = None
        for idx in range(n_laps):
            lap_num = idx + 1
            cum_a += laps_a[idx] + (pit_loss_a if lap_num in pit_a else 0.0)
            cum_b += laps_b[idx] + (pit_loss_b if lap_num in pit_b else 0.0)
            diff = round(cum_b - cum_a, 3)
            if prev_diff is not None and crossover_lap is None:
                if (prev_diff < 0 <= diff) or (prev_diff > 0 >= diff):
                    crossover_lap = lap_num
            prev_diff = diff
            lap_deltas.append({"lap": lap_num, "deltaBMinusA": diff, "cumA": round(cum_a, 3), "cumB": round(cum_b, 3)})

    return StrategySimulateResponseData(
        results=results,
        fastestStrategy=fastest_name,
        crossoverLap=crossover_lap,
        lapDeltas=lap_deltas,
    )
