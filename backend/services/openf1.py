"""
F1 PULSE Backend — OpenF1 API service adapter.
Docs: https://openf1.org/
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any, Optional

import httpx
from fastapi import HTTPException

from cache import cache
from config import get_settings
from models.schemas import (
    DriverRaceData,
    LapEntry,
    RaceControlEvent,
    SectorBestEntry,
    SectorBests,
    StintEntry,
    TimingDriver,
    TimingFeedData,
    TimingSession,
    TimingSessionInfo,
)

# ---------------------------------------------------------------------------
# Compound normalisation (single-letter abbreviations matching dashboard.css)
# ---------------------------------------------------------------------------
_COMPOUND_DISPLAY = {
    "SOFT": "S",
    "MEDIUM": "M",
    "HARD": "H",
    "INTERMEDIATE": "I",
    "WET": "W",
    "UNKNOWN": "?",
}

# Flag severity mapping
_FLAG_SEVERITY: dict[str, str] = {
    "GREEN": "info",
    "YELLOW": "warning",
    "DOUBLE YELLOW": "warning",
    "RED": "danger",
    "SAFETY CAR": "warning",
    "VIRTUAL SAFETY CAR": "warning",
    "CHEQUERED": "info",
}

# Track status code → label
_TRACK_STATUS: dict[str, str] = {
    "1": "Track Clear",
    "2": "Yellow Flag",
    "3": "Flag",
    "4": "Safety Car",
    "5": "Red Flag",
    "6": "Virtual Safety Car",
    "7": "Virtual Safety Car Ending",
}


def _compound(raw: Optional[str]) -> Optional[str]:
    if raw is None:
        return None
    return _COMPOUND_DISPLAY.get(raw.upper(), raw.capitalize())


def _fmt_lap(seconds: Optional[float]) -> Optional[str]:
    if seconds is None:
        return None
    m = int(seconds // 60)
    s = seconds - m * 60
    return f"{m}:{s:06.3f}"


def _fmt_sec(seconds: Optional[float]) -> Optional[str]:
    if seconds is None:
        return None
    return f"{seconds:.3f}"


async def _get(path: str, params: dict | None = None) -> list[dict]:
    cfg = get_settings()
    url = f"{cfg.openf1_base_url}{path}"
    try:
        async with httpx.AsyncClient(timeout=cfg.http_timeout) as client:
            resp = await client.get(url, params=params or {})
            resp.raise_for_status()
            return resp.json()
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail=f"OpenF1 timed out: {url}")
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == 404:
            raise HTTPException(status_code=404, detail="OpenF1: resource not found")
        raise HTTPException(status_code=502, detail=f"OpenF1 error {exc.response.status_code}")
    except httpx.RequestError as exc:
        raise HTTPException(status_code=502, detail=f"OpenF1 unreachable: {exc}")


# ---------------------------------------------------------------------------
# Sessions list & status calculation
# ---------------------------------------------------------------------------

def _parse_iso(iso_str: Optional[str]) -> Optional[datetime]:
    if not iso_str:
        return None
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def calculate_session_status(
    date_start_str: Optional[str],
    date_end_str: Optional[str],
    now: Optional[datetime] = None,
) -> str:
    """
    Calculate session status based on start and end dates:
      - Upcoming: now < date_start
      - Live: date_start <= now <= date_end (or now >= date_start if date_end is missing)
      - Completed: now > date_end
      - Archived: missing timestamps or historical unknown
    """
    if now is None:
        now = datetime.now(timezone.utc)
    start_dt = _parse_iso(date_start_str)
    end_dt = _parse_iso(date_end_str)

    if not start_dt and not end_dt:
        return "Archived"

    if start_dt and now < start_dt:
        return "Upcoming"

    if end_dt and now > end_dt:
        return "Completed"

    if start_dt and end_dt and start_dt <= now <= end_dt:
        return "Live"

    if start_dt and now >= start_dt and not end_dt:
        return "Live"

    return "Completed"


async def get_sessions(year: int) -> list[TimingSession]:
    cache_key = f"openf1:raw_sessions:{year}"
    raw = await cache.get(cache_key)
    if raw is None:
        raw = await _get("/sessions", {"year": year})
        await cache.set(cache_key, raw, get_settings().ttl_sessions)

    now = datetime.now(timezone.utc)

    result: list[TimingSession] = []
    for s in raw:
        stat = calculate_session_status(s.get("date_start"), s.get("date_end"), now)
        result.append(
            TimingSession(
                sessionKey=s.get("session_key", 0),
                sessionName=s.get("session_name", ""),
                circuitName=s.get("circuit_short_name") or s.get("circuit_key", ""),
                sessionType=s.get("session_type", ""),
                year=s.get("year", year),
                dateStart=s.get("date_start"),
                country=s.get("country_name") or s.get("country_code", ""),
                status=stat,
            )
        )

    # sort newest first
    result.sort(key=lambda x: x.dateStart or "", reverse=True)
    return result


# ---------------------------------------------------------------------------
# Timing feed (compose from multiple OpenF1 endpoints)
# ---------------------------------------------------------------------------

async def get_timing_feed(session_key: int) -> tuple[TimingFeedData, Optional[str]]:
    cache_key = f"openf1:timing:{session_key}"
    cfg = get_settings()

    # For live (very recent) sessions use short TTL, else longer
    cached = await cache.get(cache_key)
    if cached is not None:
        if isinstance(cached, tuple):
            return cached
        return cached, None

    # Fetch in parallel
    task_keys = ["sessions", "drivers", "intervals", "laps", "stints", "race_control", "weather"]
    tasks = [
        asyncio.create_task(_get("/sessions", {"session_key": session_key})),
        asyncio.create_task(_get("/drivers", {"session_key": session_key})),
        asyncio.create_task(_get("/intervals", {"session_key": session_key})),
        asyncio.create_task(_get("/laps", {"session_key": session_key})),
        asyncio.create_task(_get("/stints", {"session_key": session_key})),
        asyncio.create_task(_get("/race_control", {"session_key": session_key})),
        asyncio.create_task(_get("/weather", {"session_key": session_key})),
    ]

    results = await asyncio.gather(*tasks, return_exceptions=True)

    failed_sources = [
        name for name, res in zip(task_keys, results) if isinstance(res, Exception)
    ]
    partial_note = None
    if failed_sources:
        partial_note = f"Partial timing data: unavailable upstream sources ({', '.join(failed_sources)})"

    (
        sessions_raw,
        drivers_raw,
        intervals_raw,
        laps_raw,
        stints_raw,
        rc_raw,
        weather_raw,
    ) = results

    # Normalize failed responses to empty lists
    sessions_raw = sessions_raw if isinstance(sessions_raw, list) else []
    drivers_raw = drivers_raw if isinstance(drivers_raw, list) else []
    intervals_raw = intervals_raw if isinstance(intervals_raw, list) else []
    laps_raw = laps_raw if isinstance(laps_raw, list) else []
    stints_raw = stints_raw if isinstance(stints_raw, list) else []
    rc_raw = rc_raw if isinstance(rc_raw, list) else []
    weather_raw = weather_raw if isinstance(weather_raw, list) else []

    # --- Session info ---
    sess_info = TimingSessionInfo()
    if isinstance(sessions_raw, list) and sessions_raw:
        s = sessions_raw[0]
        sess_info.sessionName = s.get("session_name")
        sess_info.circuitName = s.get("circuit_short_name") or s.get("circuit_key")
        sess_info.sessionType = s.get("session_type")

    # --- Weather (latest entry) ---
    if isinstance(weather_raw, list) and weather_raw:
        w = weather_raw[-1]
        sess_info.airTemp = w.get("air_temperature")
        sess_info.trackTemp = w.get("track_temperature")
        sess_info.humidity = w.get("humidity")
        sess_info.windSpeed = w.get("wind_speed")

    # --- Driver map ---
    driver_map: dict[int, dict] = {}
    if isinstance(drivers_raw, list):
        for d in drivers_raw:
            num = d.get("driver_number")
            if num is not None:
                driver_map[int(num)] = d

    # --- Latest lap per driver ---
    latest_lap: dict[int, dict] = {}
    if isinstance(laps_raw, list):
        for lap in laps_raw:
            num = lap.get("driver_number")
            if num is None:
                continue
            num = int(num)
            existing = latest_lap.get(num)
            if existing is None or lap.get("lap_number", 0) > existing.get("lap_number", 0):
                latest_lap[num] = lap

    # --- Personal best per sector per driver (excluding pit-in, pit-out, and invalid laps) ---
    pb_s1: dict[int, float] = {}
    pb_s2: dict[int, float] = {}
    pb_s3: dict[int, float] = {}
    overall_fastest: dict[int, float] = {}
    if isinstance(laps_raw, list):
        for lap in laps_raw:
            num = lap.get("driver_number")
            if num is None:
                continue
            num = int(num)
            is_pit = bool(lap.get("is_pit_out_lap") or lap.get("is_pit_in_lap"))
            if is_pit:
                continue

            dur = lap.get("lap_duration")
            if dur and dur > 0 and (num not in overall_fastest or dur < overall_fastest[num]):
                overall_fastest[num] = dur

            s1 = lap.get("duration_sector_1")
            s2 = lap.get("duration_sector_2")
            s3 = lap.get("duration_sector_3")
            if s1 and s1 > 0 and (num not in pb_s1 or s1 < pb_s1[num]):
                pb_s1[num] = s1
            if s2 and s2 > 0 and (num not in pb_s2 or s2 < pb_s2[num]):
                pb_s2[num] = s2
            if s3 and s3 > 0 and (num not in pb_s3 or s3 < pb_s3[num]):
                pb_s3[num] = s3

    # --- Session-best per sector ---
    best_s1_driver: Optional[int] = None
    best_s1_time: Optional[float] = None
    best_s2_driver: Optional[int] = None
    best_s2_time: Optional[float] = None
    best_s3_driver: Optional[int] = None
    best_s3_time: Optional[float] = None
    for num, t in pb_s1.items():
        if best_s1_time is None or t < best_s1_time:
            best_s1_time = t
            best_s1_driver = num
    for num, t in pb_s2.items():
        if best_s2_time is None or t < best_s2_time:
            best_s2_time = t
            best_s2_driver = num
    for num, t in pb_s3.items():
        if best_s3_time is None or t < best_s3_time:
            best_s3_time = t
            best_s3_driver = num

    def _sector_best_entry(driver_num: Optional[int], t: Optional[float]) -> SectorBestEntry:
        if driver_num is None or t is None:
            return SectorBestEntry()
        d = driver_map.get(driver_num, {})
        return SectorBestEntry(
            time=_fmt_sec(t),
            driver=d.get("name_acronym"),
            team=d.get("team_name"),
        )

    sector_bests = SectorBests(
        s1=_sector_best_entry(best_s1_driver, best_s1_time),
        s2=_sector_best_entry(best_s2_driver, best_s2_time),
        s3=_sector_best_entry(best_s3_driver, best_s3_time),
    )

    # --- Fastest overall for session ---
    fastest_num: Optional[int] = None
    fastest_time: Optional[float] = None
    for num, t in overall_fastest.items():
        if fastest_time is None or t < fastest_time:
            fastest_time = t
            fastest_num = num
    if fastest_num is not None:
        d = driver_map.get(fastest_num, {})
        sess_info.fastestDriver = d.get("name_acronym")
        sess_info.fastestLapTime = _fmt_lap(fastest_time)

    # --- Latest interval per driver ---
    interval_map: dict[int, dict] = {}
    if isinstance(intervals_raw, list):
        for iv in intervals_raw:
            num = iv.get("driver_number")
            if num is None:
                continue
            num = int(num)
            existing = interval_map.get(num)
            if existing is None or iv.get("date", "") >= existing.get("date", ""):
                interval_map[num] = iv

    # --- Latest stint per driver ---
    stint_map: dict[int, dict] = {}
    if isinstance(stints_raw, list):
        for st in stints_raw:
            num = st.get("driver_number")
            if num is None:
                continue
            num = int(num)
            existing = stint_map.get(num)
            if existing is None or st.get("stint_number", 0) >= existing.get("stint_number", 0):
                stint_map[num] = st

    # --- Compose driver list ---
    drivers_out: list[TimingDriver] = []
    for num, d in sorted(driver_map.items()):
        lap = latest_lap.get(num, {})
        interval = interval_map.get(num, {})
        stint = stint_map.get(num, {})
        lap_dur = lap.get("lap_duration")

        s1_v = lap.get("duration_sector_1")
        s2_v = lap.get("duration_sector_2")
        s3_v = lap.get("duration_sector_3")

        def _sec_status(driver_num: int, sector_time: Optional[float], pb: dict[int, float], session_best: Optional[float]) -> str:
            if sector_time is None:
                return "normal"
            if session_best is not None and abs(sector_time - session_best) < 0.001:
                return "purple"
            personal_best = pb.get(driver_num)
            if personal_best is not None and abs(sector_time - personal_best) < 0.001:
                return "green"
            return "normal"

        team_color = d.get("team_colour")
        if team_color and not team_color.startswith("#"):
            team_color = "#" + team_color

        # Tyre age and pit stop count
        pit_count = max(0, stint.get("stint_number", 1) - 1) if stint else None
        tyre_age_start = stint.get("tyre_age_at_start", 0) or 0
        lap_start = stint.get("lap_start", 1) or 1
        driver_current_lap = lap.get("lap_number") or lap_start
        tyre_age = max(0, (driver_current_lap - lap_start) + tyre_age_start) if stint else None

        # Track, pit and retirement status
        is_pit_in = bool(lap.get("is_pit_in_lap"))
        is_pit_out = bool(lap.get("is_pit_out_lap"))
        in_pit = is_pit_in or (is_pit_out and lap_dur is None)

        is_retired = bool(
            interval.get("retired")
            or interval.get("status") == "Retired"
            or d.get("status") == "Retired"
        )
        if is_retired:
            pit_status = "RETIRED"
        elif in_pit:
            pit_status = "IN PIT"
        elif stint or lap:
            pit_status = "ON TRACK"
        else:
            pit_status = "UNKNOWN"

        # Gap and interval values
        pos = interval.get("position")
        gap_val = interval.get("gap_to_leader")
        if pos == 1 or gap_val == 0.0 or gap_val == "0.0":
            gap_str = "LEADER"
        elif gap_val is not None:
            if isinstance(gap_val, (int, float)):
                gap_str = f"+{gap_val:.3f}"
            else:
                gap_str = str(gap_val)
        else:
            gap_str = None

        iv_val = interval.get("interval")
        if pos == 1:
            iv_str = "LEADER"
        elif iv_val is not None:
            if isinstance(iv_val, (int, float)):
                iv_str = f"+{iv_val:.3f}" if iv_val > 0 else f"{iv_val:.3f}"
            else:
                iv_str = str(iv_val)
        else:
            iv_str = None

        drivers_out.append(
            TimingDriver(
                position=pos,
                number=str(num),
                code=d.get("name_acronym"),
                name=d.get("full_name"),
                teamId=d.get("team_name", "").lower().replace(" ", "_"),
                teamName=d.get("team_name"),
                teamColor=team_color,
                lap=lap.get("lap_number"),
                lastLap=_fmt_lap(lap_dur),
                lastLapSec=lap_dur,
                s1=_fmt_sec(s1_v),
                s1Status=_sec_status(num, s1_v, pb_s1, best_s1_time),
                s2=_fmt_sec(s2_v),
                s2Status=_sec_status(num, s2_v, pb_s2, best_s2_time),
                s3=_fmt_sec(s3_v),
                s3Status=_sec_status(num, s3_v, pb_s3, best_s3_time),
                gap=gap_str,
                interval=iv_str,
                compound=_compound(stint.get("compound")),
                tyreAge=tyre_age,
                pitCount=pit_count,
                pitStatus=pit_status,
                inPit=in_pit,
                retired=is_retired,
            )
        )

    # Sort by position
    drivers_out.sort(key=lambda x: x.position if x.position is not None else 999)

    # --- Race control events & track status resolution ---
    rc_events: list[RaceControlEvent] = []
    if isinstance(rc_raw, list):
        for i, ev in enumerate(rc_raw):
            flag = ev.get("flag") or ""
            severity = _FLAG_SEVERITY.get(flag.upper(), "info")
            rc_events.append(
                RaceControlEvent(
                    id=str(ev.get("date", i)),
                    time=ev.get("date"),
                    lap=ev.get("lap_number"),
                    flag=flag or None,
                    message=ev.get("message", ""),
                    severity=severity,
                )
            )

            # Documented OpenF1 track status mappings from race control stream
            u_flag = (flag or "").upper()
            u_msg = (ev.get("message") or "").upper()
            if u_flag in ("GREEN", "CLEAR") or "TRACK CLEAR" in u_msg or "GREEN FLAG" in u_msg:
                sess_info.trackStatus = "Track Clear"
                sess_info.trackStatusCode = "1"
            elif u_flag == "YELLOW" or "YELLOW FLAG" in u_msg:
                sess_info.trackStatus = "Yellow Flag"
                sess_info.trackStatusCode = "2"
            elif u_flag == "DOUBLE YELLOW":
                sess_info.trackStatus = "Double Yellow Flag"
                sess_info.trackStatusCode = "3"
            elif "SAFETY CAR" in u_msg and "VIRTUAL" not in u_msg:
                sess_info.trackStatus = "Safety Car"
                sess_info.trackStatusCode = "4"
            elif u_flag == "RED" or "RED FLAG" in u_msg:
                sess_info.trackStatus = "Red Flag"
                sess_info.trackStatusCode = "5"
            elif "VIRTUAL SAFETY CAR" in u_msg:
                if "ENDING" in u_msg:
                    sess_info.trackStatus = "Virtual Safety Car Ending"
                    sess_info.trackStatusCode = "7"
                else:
                    sess_info.trackStatus = "Virtual Safety Car"
                    sess_info.trackStatusCode = "6"
            elif u_flag == "CHEQUERED" or "CHEQUERED" in u_msg:
                sess_info.trackStatus = "Chequered Flag"
                sess_info.trackStatusCode = "1"

    rc_events.reverse()  # newest first

    # Update lap count
    if latest_lap:
        max_lap = max((l.get("lap_number", 0) for l in latest_lap.values()), default=None)
        if max_lap:
            sess_info.currentLap = max_lap

    feed = TimingFeedData(
        session=sess_info,
        drivers=drivers_out,
        raceControl=rc_events,
        sectorBest=sector_bests,
    )

    # Determine TTL — use short TTL (live session assumed if data is recent)
    await cache.set(cache_key, (feed, partial_note), cfg.ttl_timing_live)
    return feed, partial_note


# ---------------------------------------------------------------------------
# Driver race lap data (for Driver Analytics page)
# ---------------------------------------------------------------------------

async def get_driver_race_data(driver_code: str, session_key: int) -> tuple[DriverRaceData, Optional[str]]:
    cache_key = f"openf1:driver_race:{session_key}:{driver_code.upper()}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    # First find driver number for this code in session
    drivers_raw = await _get("/drivers", {"session_key": session_key})
    driver_num: Optional[int] = None
    for d in drivers_raw:
        if (d.get("name_acronym") or "").upper() == driver_code.upper():
            driver_num = d.get("driver_number")
            break

    if driver_num is None:
        raise HTTPException(status_code=404, detail=f"Driver {driver_code} not in session {session_key}")

    # Fetch laps, stints, and session info concurrently
    laps_res, stints_res, sess_res = await asyncio.gather(
        _get("/laps", {"session_key": session_key, "driver_number": driver_num}),
        _get("/stints", {"session_key": session_key, "driver_number": driver_num}),
        _get("/sessions", {"session_key": session_key}),
        return_exceptions=True,
    )

    failed_sources: list[str] = []
    laps_raw = [] if isinstance(laps_res, Exception) else laps_res
    if isinstance(laps_res, Exception):
        failed_sources.append("laps")

    stints_raw = [] if isinstance(stints_res, Exception) else stints_res
    if isinstance(stints_res, Exception):
        failed_sources.append("stints")

    partial_note: Optional[str] = None
    if failed_sources:
        partial_note = f"Partial telemetry available; failed sources: {', '.join(failed_sources)}"

    # Determine if session is currently Live
    is_live = False
    if isinstance(sess_res, list) and sess_res:
        s0 = sess_res[0]
        status = calculate_session_status(s0.get("date_start"), s0.get("date_end"))
        if status == "Live":
            is_live = True

    stint_compound_by_lap: dict[int, str] = {}
    stints: list[StintEntry] = []
    if isinstance(stints_raw, list):
        for st in stints_raw:
            compound = _compound(st.get("compound")) or "Unknown"
            s_start = st.get("lap_start", 1) or 1
            s_end = st.get("lap_end", s_start) or s_start
            stints.append(
                StintEntry(
                    compound=compound,
                    startLap=s_start,
                    endLap=s_end,
                )
            )
            for lap_idx in range(s_start, s_end + 1):
                stint_compound_by_lap[lap_idx] = compound

    laps: list[LapEntry] = []
    lap_durations: list[float] = []
    s1_list: list[float] = []
    s2_list: list[float] = []
    s3_list: list[float] = []

    if isinstance(laps_raw, list):
        for lap in laps_raw:
            dur = lap.get("lap_duration")
            lap_num = lap.get("lap_number", 0)
            is_pit = bool(lap.get("is_pit_out_lap") or lap.get("is_pit_in_lap"))
            comp = _compound(lap.get("compound")) or stint_compound_by_lap.get(lap_num)

            # Store numeric seconds (float) matching LapEntry schema
            time_val: Optional[float] = round(float(dur), 3) if (dur is not None and not is_pit) else None

            laps.append(
                LapEntry(
                    lap=lap_num,
                    time=time_val,
                    compound=comp,
                    tyreAge=None,
                    pit=is_pit,
                )
            )
            if dur is not None and not is_pit:
                f_dur = float(dur)
                lap_durations.append(f_dur)
                s1 = lap.get("duration_sector_1")
                s2 = lap.get("duration_sector_2")
                s3 = lap.get("duration_sector_3")
                if s1 is not None and float(s1) > 0:
                    s1_list.append(float(s1))
                if s2 is not None and float(s2) > 0:
                    s2_list.append(float(s2))
                if s3 is not None and float(s3) > 0:
                    s3_list.append(float(s3))

    avg_lap: Optional[float] = None
    fastest_lap: Optional[float] = None
    consistency: Optional[float] = None
    if lap_durations:
        avg = sum(lap_durations) / len(lap_durations)
        avg_lap = round(avg, 3)
        fastest_lap = round(min(lap_durations), 3)
        # Pace Coefficient of Variation % (CV): (std_dev / mean) * 100
        # Motorsport standard: lower percentage indicates tighter lap-to-lap pace consistency
        if len(lap_durations) >= 2:
            import math
            variance = sum((t - avg) ** 2 for t in lap_durations) / len(lap_durations)
            sd = math.sqrt(variance)
            consistency = round((sd / avg) * 100.0, 2)
        else:
            consistency = None

    # Compute sector averages independently
    sector_averages = [
        round(sum(s1_list) / len(s1_list), 3) if s1_list else None,
        round(sum(s2_list) / len(s2_list), 3) if s2_list else None,
        round(sum(s3_list) / len(s3_list), 3) if s3_list else None,
    ]

    result = DriverRaceData(
        code=driver_code.upper(),
        laps=laps,
        stints=stints,
        averageLap=avg_lap,
        fastestLap=fastest_lap,
        sectorAverages=sector_averages,
        consistency=consistency,
    )

    cfg = get_settings()
    ttl = cfg.ttl_timing_live if is_live else cfg.ttl_results
    await cache.set(cache_key, (result, partial_note), ttl)
    return result, partial_note


# ---------------------------------------------------------------------------
# Health ping
# ---------------------------------------------------------------------------

async def ping() -> tuple[bool, Optional[float]]:
    """Check OpenF1 reachability. Returns (ok, latency_ms)."""
    import time
    cfg = get_settings()
    try:
        t0 = time.monotonic()
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(f"{cfg.openf1_base_url}/sessions", params={"year": 2024, "session_key": "latest"})
        latency = (time.monotonic() - t0) * 1000
        return resp.status_code < 500, latency
    except Exception:
        return False, None
