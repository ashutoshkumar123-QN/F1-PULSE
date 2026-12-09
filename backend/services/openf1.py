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
from services.limiter import OpenF1RateLimiter, SingleFlight, parse_retry_after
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
    TyreAnalysisData,
    TyreComparison,
    TyreCompoundOverview,
    TyreDriverSummary,
    TyreLapData,
    TyrePaceStint,
    TyreStintDetail,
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

_COMPOUND_NAMES = {
    "S": "Soft",
    "M": "Medium",
    "H": "Hard",
    "I": "Intermediate",
    "W": "Wet",
    "?": "Unknown",
}

_COMPOUND_COLORS = {
    "S": "#ef4444",
    "M": "#facc15",
    "H": "#e5e7eb",
    "I": "#22c55e",
    "W": "#3b82f6",
    "?": "#9ca3af",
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


# Shared backend rate limiter & request deduplicator
rate_limiter = OpenF1RateLimiter(
    max_per_second=get_settings().openf1_rate_limit_per_second,
    max_per_minute=get_settings().openf1_rate_limit_per_minute,
)
single_flight = SingleFlight()


async def _fetch_with_retry(path: str, params: dict | None = None) -> list[dict]:
    cfg = get_settings()
    url = f"{cfg.openf1_base_url}{path}"
    max_retries = 3
    base_backoff = 0.5

    for attempt in range(max_retries + 1):
        await rate_limiter.acquire()
        try:
            async with httpx.AsyncClient(timeout=cfg.http_timeout) as client:
                resp = await client.get(url, params=params or {})

                if resp.status_code == 429:
                    if attempt < max_retries:
                        retry_after = parse_retry_after(resp.headers.get("retry-after"))
                        backoff = (
                            retry_after
                            if (retry_after is not None and retry_after > 0)
                            else (base_backoff * (2**attempt))
                        )
                        rate_limiter.set_cooldown(backoff)
                        await asyncio.sleep(backoff)
                        continue
                    else:
                        raise HTTPException(
                            status_code=502,
                            detail="OpenF1 error 429: Rate limit exceeded after retries",
                        )

                resp.raise_for_status()
                return resp.json()

        except httpx.TimeoutException:
            raise HTTPException(status_code=504, detail=f"OpenF1 timed out: {url}")
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code == 404:
                raise HTTPException(status_code=404, detail="OpenF1: resource not found")
            if exc.response.status_code == 429:
                if attempt < max_retries:
                    retry_after = parse_retry_after(exc.response.headers.get("retry-after"))
                    backoff = (
                        retry_after
                        if (retry_after is not None and retry_after > 0)
                        else (base_backoff * (2**attempt))
                    )
                    rate_limiter.set_cooldown(backoff)
                    await asyncio.sleep(backoff)
                    continue
                raise HTTPException(
                    status_code=502,
                    detail="OpenF1 error 429: Rate limit exceeded after retries",
                )
            raise HTTPException(status_code=502, detail=f"OpenF1 error {exc.response.status_code}")
        except httpx.RequestError as exc:
            raise HTTPException(status_code=502, detail=f"OpenF1 unreachable: {exc}")


async def _get(path: str, params: dict | None = None) -> list[dict]:
    p_tuple = tuple(sorted((k, str(v)) for k, v in params.items())) if params else ()
    flight_key = f"{path}:{p_tuple}"
    return await single_flight.execute(
        flight_key,
        lambda: _fetch_with_retry(path, params),
    )


async def get_session_drivers(session_key: int) -> list[dict]:
    """
    Fetch and cache session drivers by session key.
    Reused across driver comparisons and timing feed to avoid redundant upstream OpenF1 hits.
    """
    cache_key = f"openf1:session_drivers:{session_key}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    try:
        drivers_raw = await _get("/drivers", {"session_key": session_key})
    except HTTPException as exc:
        if exc.status_code == 404:
            drivers_raw = []
        else:
            raise

    # Do not cache failed API responses as successful empty data
    if isinstance(drivers_raw, list) and drivers_raw:
        await cache.set(cache_key, drivers_raw, get_settings().ttl_sessions)
    return drivers_raw


async def get_session_stints(session_key: int) -> list[dict]:
    """Fetch and cache all stints for a session."""
    cache_key = f"openf1:session_stints:{session_key}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    try:
        stints_raw = await _get("/stints", {"session_key": session_key})
    except HTTPException as exc:
        if exc.status_code == 404:
            stints_raw = []
        else:
            raise

    if isinstance(stints_raw, list) and stints_raw:
        await cache.set(cache_key, stints_raw, get_settings().ttl_sessions)
    return stints_raw if isinstance(stints_raw, list) else []


async def get_session_laps(session_key: int) -> list[dict]:
    """Fetch and cache all laps for a session."""
    cache_key = f"openf1:session_laps:{session_key}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    try:
        laps_raw = await _get("/laps", {"session_key": session_key})
    except HTTPException as exc:
        if exc.status_code == 404:
            laps_raw = []
        else:
            raise

    if isinstance(laps_raw, list) and laps_raw:
        await cache.set(cache_key, laps_raw, get_settings().ttl_sessions)
    return laps_raw if isinstance(laps_raw, list) else []


async def get_session_pits(session_key: int) -> list[dict]:
    """
    Fetch and cache all pit stop events for a session.
    HTTP 404 is treated as an unavailable optional resource ([]), while 429/502/504
    and network errors propagate so callers can record partial-data status without
    silently representing a failure as zero pit stops.
    """
    cache_key = f"openf1:session_pits:{session_key}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    try:
        pits_raw = await _get("/pit", {"session_key": session_key})
    except HTTPException as exc:
        if exc.status_code == 404:
            return []
        raise

    if isinstance(pits_raw, list) and pits_raw:
        await cache.set(cache_key, pits_raw, get_settings().ttl_sessions)
    return pits_raw if isinstance(pits_raw, list) else []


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
        # Do not cache failed API responses as successful empty data
        if isinstance(raw, list) and raw:
            await cache.set(cache_key, raw, get_settings().ttl_sessions)

    now = datetime.now(timezone.utc)

    result: list[TimingSession] = []
    for s in raw:
        stat = calculate_session_status(s.get("date_start"), s.get("date_end"), now)
        result.append(
            TimingSession(
                sessionKey=s.get("session_key", 0),
                meetingKey=s.get("meeting_key"),
                sessionName=s.get("session_name", ""),
                circuitName=s.get("circuit_short_name") or s.get("circuit_key", ""),
                location=s.get("location"),
                sessionType=s.get("session_type", ""),
                year=s.get("year", year),
                dateStart=s.get("date_start"),
                dateEnd=s.get("date_end"),
                gmtOffset=s.get("gmt_offset"),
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

async def _resolve_scheduled_race_laps(
    year: Optional[int],
    date_start: Optional[str],
    country: Optional[str],
    circuit: Optional[str],
) -> Optional[int]:
    """
    Retrieve official completed/scheduled race lap distance from Jolpica race results
    when OpenF1 /sessions omits total_laps. Returns None if unavailable.
    """
    if not year or not date_start:
        return None
    date_prefix = str(date_start)[:10]
    cache_key = f"jolpica:scheduled_laps:{year}:{date_prefix}:{(country or '').lower()}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached if cached > 0 else None

    try:
        from services import jolpica
        cal = await jolpica.get_schedule(str(year))
        target_dt = _parse_iso(date_prefix)
        matched_round: Optional[int] = None
        c_norm = (country or "").strip().lower()
        circ_norm = (circuit or "").strip().lower()
        for r in cal:
            r_dt = _parse_iso(r.date)
            if target_dt and r_dt and abs((target_dt - r_dt).total_seconds()) <= 4 * 86400:
                rc = (r.country or "").strip().lower()
                rcirc = (r.circuit or "").strip().lower()
                if (c_norm and rc and (c_norm in rc or rc in c_norm)) or (circ_norm and rcirc and (circ_norm in rcirc or rcirc in circ_norm)):
                    matched_round = r.round
                    break
        if matched_round is None:
            return None

        data = await jolpica._get(f"/{year}/{matched_round}/results")
        races = data.get("MRData", {}).get("RaceTable", {}).get("Races", [])
        if races and races[0].get("Results"):
            laps_raw = races[0]["Results"][0].get("laps")
            if laps_raw is not None and str(laps_raw).isdigit() and int(laps_raw) > 0:
                val = int(laps_raw)
                await cache.set(cache_key, val, get_settings().ttl_results)
                return val
    except Exception:
        return None
    return None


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
        asyncio.create_task(get_session_drivers(session_key)),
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
    session_year: Optional[int] = None
    if isinstance(sessions_raw, list) and sessions_raw:
        s = sessions_raw[0]
        sess_info.sessionName = s.get("session_name")
        sess_info.circuitName = s.get("circuit_short_name") or s.get("circuit_key")
        sess_info.sessionType = s.get("session_type")
        sess_info.country = s.get("country_name") or s.get("country_code")
        sess_info.dateStart = s.get("date_start")
        sess_info.dateEnd = s.get("date_end")
        sess_info.gmtOffset = s.get("gmt_offset")
        session_year = s.get("year")
        if s.get("total_laps") is not None:
            try:
                tl = int(s["total_laps"])
                if tl > 0:
                    sess_info.totalLaps = tl
                    sess_info.scheduledLaps = tl
            except (ValueError, TypeError):
                pass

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
    # Determine session status from sessions_raw
    session_status = "Unknown"
    if isinstance(sessions_raw, list) and sessions_raw:
        s0 = sessions_raw[0]
        if isinstance(s0, dict) and (s0.get("date_start") or s0.get("date_end")):
            status = calculate_session_status(s0.get("date_start"), s0.get("date_end"))
            if status in ("Completed", "Live", "Upcoming"):
                session_status = status
            else:
                session_status = "Unknown"
    sess_info.status = session_status

    # For sessions where interval positions are absent (e.g. Qualifying, Practice) or partial,
    # calculate ranking based on overall fastest lap
    lap_ranked_nums = sorted(
        [num for num, dur in overall_fastest.items() if dur and dur > 0],
        key=lambda n: overall_fastest[n],
    )
    lap_rank_map = {num: rank + 1 for rank, num in enumerate(lap_ranked_nums)}
    fastest_session_lap = overall_fastest[lap_ranked_nums[0]] if lap_ranked_nums else None

    drivers_out: list[TimingDriver] = []
    for num, d in sorted(driver_map.items()):
        lap = latest_lap.get(num, {})
        interval = interval_map.get(num, {})
        stint = stint_map.get(num, {})
        lap_dur = lap.get("lap_duration")
        if lap_dur is None and num in overall_fastest:
            lap_dur = overall_fastest[num]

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
        has_pit_lap = is_pit_in or (is_pit_out and lap_dur is None)

        is_retired = bool(
            interval.get("retired")
            or str(interval.get("status", "")).strip().lower() == "retired"
            or str(d.get("status", "")).strip().lower() == "retired"
        )

        has_participated = bool(
            lap
            or stint
            or interval.get("position") is not None
            or lap_dur is not None
            or num in overall_fastest
        )

        if is_retired:
            pit_status = "RETIRED"
            in_pit = False
        elif session_status == "Live":
            if has_pit_lap:
                pit_status = "IN PIT"
                in_pit = True
            elif stint or lap:
                pit_status = "ON TRACK"
                in_pit = False
            else:
                pit_status = "UNKNOWN"
                in_pit = False
        elif session_status == "Completed":
            # Completed sessions: do not show ON TRACK or IN PIT based on historical laps
            if has_participated:
                pit_status = "FINISHED"
                in_pit = False
            else:
                pit_status = "UNKNOWN"
                in_pit = False
        elif session_status == "Upcoming":
            # Upcoming sessions: never show ON TRACK
            pit_status = "UNKNOWN"
            in_pit = False
        else:
            # Missing or archived status information: show UNKNOWN, never infer current activity
            pit_status = "UNKNOWN"
            in_pit = False

        # Gap and interval values
        pos = interval.get("position")
        if pos is None:
            pos = lap_rank_map.get(num)

        gap_val = interval.get("gap_to_leader")
        if pos == 1 or gap_val == 0.0 or gap_val == "0.0":
            gap_str = "LEADER"
        elif gap_val is not None:
            if isinstance(gap_val, (int, float)):
                gap_str = f"+{gap_val:.3f}"
            else:
                gap_str = str(gap_val)
        elif num in overall_fastest and fastest_session_lap is not None:
            diff = overall_fastest[num] - fastest_session_lap
            gap_str = "LEADER" if diff <= 0.0001 else f"+{diff:.3f}"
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
        elif num in lap_rank_map and fastest_session_lap is not None:
            cur_rank = lap_rank_map[num]
            if cur_rank > 1:
                prev_num = lap_ranked_nums[cur_rank - 2]
                delta = overall_fastest[num] - overall_fastest[prev_num]
                iv_str = f"+{delta:.3f}" if delta >= 0 else f"{delta:.3f}"
            else:
                iv_str = "LEADER"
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

    # Resolve official scheduled race distance from Jolpica if OpenF1 omitted total_laps
    if (
        sess_info.scheduledLaps is None
        and session_status == "Completed"
        and (sess_info.sessionType or "").strip().lower() == "race"
    ):
        official_laps = await _resolve_scheduled_race_laps(
            session_year,
            sess_info.dateStart,
            sess_info.country,
            sess_info.circuitName,
        )
        if official_laps is not None:
            sess_info.scheduledLaps = official_laps
            sess_info.totalLaps = official_laps

    # Update lap counts separately:
    # - lastRecordedLap: exact highest lap number present in /laps telemetry
    # - currentLap: clamped to scheduledLaps on completed sessions; live progression otherwise
    if latest_lap:
        max_lap = max((l.get("lap_number", 0) for l in latest_lap.values()), default=None)
        if max_lap:
            sess_info.lastRecordedLap = max_lap
            if session_status == "Completed" and sess_info.scheduledLaps is not None:
                sess_info.currentLap = min(max_lap, sess_info.scheduledLaps)
            else:
                sess_info.currentLap = max_lap

    feed = TimingFeedData(
        session=sess_info,
        drivers=drivers_out,
        raceControl=rc_events,
        sectorBest=sector_bests,
    )

    # Determine TTL — use short TTL for live or partial sessions, ttl_results for confirmed completed sessions
    cfg = get_settings()
    ttl = cfg.ttl_results if (session_status == "Completed" and not failed_sources) else cfg.ttl_timing_live
    # Do not cache failed API responses as successful empty data:
    # If drivers failed or all sources failed, do not cache.
    should_cache = "drivers" not in failed_sources and len(failed_sources) < len(task_keys)
    if should_cache:
        await cache.set(cache_key, (feed, partial_note), ttl)
    return feed, partial_note


# ---------------------------------------------------------------------------
# Driver race lap data (for Driver Analytics page)
# ---------------------------------------------------------------------------

async def get_driver_race_data(driver_code: str, session_key: int) -> tuple[DriverRaceData, Optional[str]]:
    cache_key = f"openf1:driver_race:{session_key}:{driver_code.upper()}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    # First find driver number for this code in session (cached by session key)
    drivers_raw = await get_session_drivers(session_key)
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

    # Inspect session information request
    session_status = "Unknown"
    if isinstance(sess_res, Exception):
        failed_sources.append("sessions")
    elif isinstance(sess_res, list) and sess_res:
        s0 = sess_res[0]
        if isinstance(s0, dict) and (s0.get("date_start") or s0.get("date_end")):
            status = calculate_session_status(s0.get("date_start"), s0.get("date_end"))
            if status in ("Completed", "Live", "Upcoming"):
                session_status = status
            else:
                session_status = "Unknown"
        else:
            session_status = "Unknown"
    else:
        session_status = "Unknown"

    partial_note: Optional[str] = None
    if failed_sources:
        partial_note = f"Partial telemetry available; failed sources: {', '.join(failed_sources)}"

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
        if len(lap_durations) >= 2 and avg > 0:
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
    # Use ttl_results only when a valid session response confirms the session is Completed.
    # Use ttl_timing_live (8 seconds) when session status is Live or Unknown,
    # or when upstream sources failed.
    if session_status == "Completed" and not failed_sources:
        ttl = cfg.ttl_results
    else:
        ttl = cfg.ttl_timing_live

    # Do not cache failed API responses as successful empty data:
    # If laps failed with an upstream exception, laps is empty due to an error, not valid race data.
    if "laps" not in failed_sources:
        await cache.set(cache_key, (result, partial_note), ttl)
    return result, partial_note


# ---------------------------------------------------------------------------
# Session Tyre Analysis
# ---------------------------------------------------------------------------

def _median(values: list[float]) -> Optional[float]:
    """
    Compute the conventional median:
    - Odd n: middle sorted value x[n // 2]
    - Even n: average of the two middle sorted values (x[n // 2 - 1] + x[n // 2]) / 2
    """
    if not values:
        return None
    s = sorted(values)
    n = len(s)
    mid = n // 2
    if n % 2 == 1:
        return float(s[mid])
    return (float(s[mid - 1]) + float(s[mid])) / 2.0


def _calculate_ols_slope(x_vals: list[float], y_vals: list[float]) -> Optional[float]:
    """Calculate ordinary least squares regression slope: beta = sum((x - x_bar)(y - y_bar)) / sum((x - x_bar)^2)"""
    n = len(x_vals)
    if n < 4 or len(y_vals) != n:
        return None
    x_bar = sum(x_vals) / n
    y_bar = sum(y_vals) / n
    denom = sum((x - x_bar) ** 2 for x in x_vals)
    if denom == 0:
        return None
    numer = sum((x - x_bar) * (y - y_bar) for x, y in zip(x_vals, y_vals))
    slope = numer / denom
    # Bound slope to defensible bounds (-2.0s to +2.0s per lap)
    clamped = max(-2.0, min(2.0, float(slope)))
    return round(clamped, 4)


def _build_driver_summary(
    driver_info: dict[str, Any],
    driver_stints_raw: list[dict[str, Any]],
    driver_laps_raw: list[dict[str, Any]],
    driver_pits_raw: list[dict[str, Any]],
) -> TyreDriverSummary:
    code = driver_info["code"]
    num = driver_info["number"]
    name = driver_info["name"]
    team_name = driver_info["teamName"]
    team_color = driver_info["teamColor"]

    # Map pit stop durations by lap number
    pit_duration_by_lap: dict[int, float] = {}
    for p in driver_pits_raw:
        l_num = p.get("lap_number")
        dur = p.get("pit_duration")
        if l_num is not None and dur is not None:
            try:
                pit_duration_by_lap[int(l_num)] = float(dur)
            except (ValueError, TypeError):
                pass

    # Sort stints by stint_number
    sorted_stints = sorted(driver_stints_raw, key=lambda s: s.get("stint_number", 0))

    stint_details: list[TyreStintDetail] = []
    pace_stints: list[TyrePaceStint] = []
    compounds_used: list[str] = []
    valid_slopes: list[tuple[float, int]] = []  # (slope, count)

    # Index laps by lap number for fast lookup
    laps_by_num: dict[int, dict[str, Any]] = {}
    for l in driver_laps_raw:
        ln = l.get("lap_number")
        if ln is not None:
            laps_by_num[int(ln)] = l

    compound_pace_accum: dict[str, list[float]] = {}

    for st in sorted_stints:
        stint_no = st.get("stint_number", len(stint_details) + 1)
        raw_comp = st.get("compound")
        comp = _compound(raw_comp) or "?"
        comp_name = _COMPOUND_NAMES.get(comp, comp)
        s_start = int(st.get("lap_start", 1) or 1)
        s_end = int(st.get("lap_end", s_start) or s_start)
        laps_count = max(0, s_end - s_start + 1)
        tyre_age_start = st.get("tyre_age_at_start")
        if tyre_age_start is not None:
            try:
                tyre_age_start = int(tyre_age_start)
            except (ValueError, TypeError):
                tyre_age_start = None

        # Look for pit stop at end of this stint (or lap_end)
        pit_dur = pit_duration_by_lap.get(s_end)

        stint_detail = TyreStintDetail(
            driverCode=code,
            driverNumber=num,
            driverName=name,
            teamName=team_name,
            teamColor=team_color,
            stintNumber=stint_no,
            compound=comp,
            compoundName=comp_name,
            startLap=s_start,
            endLap=s_end,
            lapsCount=laps_count,
            tyreAgeAtStart=tyre_age_start,
            pitDuration=pit_dur,
        )
        stint_details.append(stint_detail)
        if comp not in compounds_used:
            compounds_used.append(comp)

        # Process laps for this stint
        stint_lap_entries: list[TyreLapData] = []
        raw_lap_times: list[tuple[int, float]] = []

        for lap_idx in range(s_start, s_end + 1):
            lap_record = laps_by_num.get(lap_idx, {})
            dur = lap_record.get("lap_duration")
            is_pit_lap = bool(
                lap_record.get("is_pit_out_lap")
                or lap_record.get("is_pit_in_lap")
                or lap_idx in pit_duration_by_lap
                or (lap_idx == s_end and s_end in pit_duration_by_lap)
            )
            age = (lap_idx - s_start) + (tyre_age_start or 0) + 1

            time_sec: Optional[float] = None
            if dur is not None:
                try:
                    f_dur = float(dur)
                    if f_dur > 0:
                        time_sec = round(f_dur, 3)
                except (ValueError, TypeError):
                    pass

            # Initial validity check
            is_valid = True
            filter_reason = None

            if time_sec is None:
                is_valid = False
                filter_reason = "Missing lap time"
            elif is_pit_lap:
                is_valid = False
                filter_reason = "Pit stop transition lap"
            elif lap_idx == 1:
                is_valid = False
                filter_reason = "Race start standing lap"
            else:
                raw_lap_times.append((lap_idx, time_sec))

            stint_lap_entries.append(
                TyreLapData(
                    lap=lap_idx,
                    timeSec=time_sec,
                    timeStr=_fmt_lap(time_sec),
                    compound=comp,
                    tyreAge=age,
                    stintNumber=stint_no,
                    isValid=is_valid,
                    filterReason=filter_reason,
                )
            )

        # Outlier filtering based on configurable stint median threshold (default 112%)
        clean_times: list[float] = []
        clean_x: list[float] = []
        if raw_lap_times:
            outlier_ratio = get_settings().tyre_outlier_threshold_ratio
            pct_label = int(round(outlier_ratio * 100))
            stint_median = _median([t for _, t in raw_lap_times])
            outlier_thresh = stint_median * outlier_ratio if stint_median is not None else float("inf")

            for lap_obj in stint_lap_entries:
                if lap_obj.isValid and lap_obj.timeSec is not None:
                    if lap_obj.timeSec > outlier_thresh:
                        lap_obj.isValid = False
                        lap_obj.filterReason = f"Pace outlier ({lap_obj.timeSec:.2f}s > {pct_label}% stint median {stint_median:.2f}s)"
                    else:
                        clean_times.append(lap_obj.timeSec)
                        clean_x.append(float(lap_obj.lap))
                        if comp not in compound_pace_accum:
                            compound_pace_accum[comp] = []
                        compound_pace_accum[comp].append(lap_obj.timeSec)

        # Stint statistical summary
        mean_sec = None
        median_sec = None
        std_dev = None
        consistency_cv = None
        degradation_slope = None

        if clean_times:
            mean_sec = round(sum(clean_times) / len(clean_times), 3)
            raw_med = _median(clean_times)
            median_sec = round(raw_med, 3) if raw_med is not None else None
            if len(clean_times) >= 2 and mean_sec > 0:
                import math
                variance = sum((t - mean_sec) ** 2 for t in clean_times) / len(clean_times)
                std_dev = round(math.sqrt(variance), 3)
                consistency_cv = round((std_dev / mean_sec) * 100.0, 2)

            if len(clean_times) >= 4:
                slope = _calculate_ols_slope(clean_x, clean_times)
                if slope is not None:
                    degradation_slope = slope
                    valid_slopes.append((slope, len(clean_times)))

        pace_stints.append(
            TyrePaceStint(
                stintNumber=stint_no,
                compound=comp,
                compoundName=comp_name,
                startLap=s_start,
                endLap=s_end,
                totalLaps=laps_count,
                validLaps=len(clean_times),
                meanLapSec=mean_sec,
                meanLapStr=_fmt_lap(mean_sec),
                medianLapSec=median_sec,
                medianLapStr=_fmt_lap(median_sec),
                stdDevSec=std_dev,
                consistencyCV=consistency_cv,
                degradationSlopeSecPerLap=degradation_slope,
                laps=stint_lap_entries,
            )
        )

    # Compound pace aggregation for this driver
    pace_by_compound = {}
    for c_code, c_times in compound_pace_accum.items():
        if c_times:
            c_mean = sum(c_times) / len(c_times)
            c_median = _median(c_times) or c_mean
            pace_by_compound[c_code] = {
                "compound": c_code,
                "compoundName": _COMPOUND_NAMES.get(c_code, c_code),
                "color": _COMPOUND_COLORS.get(c_code, "#9ca3af"),
                "cleanLapsCount": len(c_times),
                "meanLapSec": round(c_mean, 3),
                "meanLapStr": _fmt_lap(c_mean),
                "medianLapSec": round(c_median, 3),
                "medianLapStr": _fmt_lap(c_median),
            }

    # Total pits
    total_pits = max(0, len(stint_details) - 1) if stint_details else len(driver_pits_raw)

    # Average stint length
    avg_stint_laps = (
        round(sum(s.lapsCount for s in stint_details) / len(stint_details), 1)
        if stint_details else None
    )

    # Overall degradation: weighted slope across valid stints
    overall_deg = None
    if valid_slopes:
        total_weight = sum(count for _, count in valid_slopes)
        if total_weight > 0:
            weighted_sum = sum(s * count for s, count in valid_slopes)
            overall_deg = round(weighted_sum / total_weight, 4)

    return TyreDriverSummary(
        driverCode=code,
        driverNumber=num,
        driverName=name,
        teamName=team_name,
        teamColor=team_color,
        stints=stint_details,
        compoundsUsed=compounds_used,
        totalPits=total_pits,
        avgStintLaps=avg_stint_laps,
        paceByStint=pace_stints,
        paceByCompound=pace_by_compound,
        overallDegradationSecPerLap=overall_deg,
    )


async def _get_session_metadata(session_key: int) -> list[dict]:
    """
    Resolve OpenF1 /sessions metadata for a session_key, reusing any already-cached
    raw_sessions:{year} list or session_meta:{session_key} before hitting upstream.
    """
    meta_key = f"openf1:session_meta:{session_key}"
    cached_meta = await cache.get(meta_key)
    if cached_meta is not None:
        return cached_meta

    for yr in (2026, 2025, 2024, 2023):
        raw_list = await cache.get(f"openf1:raw_sessions:{yr}")
        if isinstance(raw_list, list):
            for s in raw_list:
                if isinstance(s, dict) and s.get("session_key") == session_key:
                    await cache.set(meta_key, [s], get_settings().ttl_sessions)
                    return [s]

    sessions_raw = await _get("/sessions", {"session_key": session_key})
    if isinstance(sessions_raw, list) and sessions_raw:
        await cache.set(meta_key, sessions_raw, get_settings().ttl_sessions)
    return sessions_raw if isinstance(sessions_raw, list) else []


async def get_session_tyre_analysis(
    session_key: int,
    driver_code: Optional[str] = None,
    compare_code: Optional[str] = None,
) -> tuple[TyreAnalysisData, Optional[str]]:
    d1_key = (driver_code or "auto").upper()
    d2_key = (compare_code or "none").upper()
    cache_key = f"openf1:tyres:{session_key}:{d1_key}:{d2_key}"
    cfg = get_settings()

    cached = await cache.get(cache_key)
    if cached is not None:
        if isinstance(cached, tuple):
            return cached
        return cached, None

    # Step 1: Resolve session metadata first (reuses cached raw_sessions when available)
    sessions_res: Any
    try:
        sessions_res = await _get_session_metadata(session_key)
    except Exception as exc:
        sessions_res = exc

    if isinstance(sessions_res, HTTPException) and sessions_res.status_code == 429:
        raise sessions_res

    sessions_raw = sessions_res if isinstance(sessions_res, list) else []

    # Parse session metadata & status
    session_status = "Unavailable"
    session_name = "Grand Prix Session"
    session_type = "Race"
    circuit_name = "Circuit"
    country = ""
    meeting_key = None
    date_start = None
    date_end = None
    gmt_offset = None
    year = datetime.now(timezone.utc).year

    if sessions_raw:
        s0 = sessions_raw[0]
        if isinstance(s0, dict):
            meeting_key = s0.get("meeting_key")
            session_name = s0.get("session_name") or "Grand Prix Session"
            session_type = s0.get("session_type") or "Race"
            circuit_name = s0.get("circuit_short_name") or s0.get("circuit_key") or "Circuit"
            country = s0.get("country_name") or ""
            date_start = s0.get("date_start")
            date_end = s0.get("date_end")
            gmt_offset = s0.get("gmt_offset")
            year = s0.get("year", year)
            if date_start or date_end:
                stat = calculate_session_status(date_start, date_end)
                if stat in ("Completed", "Live", "Upcoming"):
                    session_status = stat

    # Short-circuit for Upcoming sessions: no stints/laps/pits exist yet, avoid wasting OpenF1 rate limits
    if session_status == "Upcoming":
        note = "Race has not started yet. Tyre strategy telemetry will become available once the session begins."
        payload = TyreAnalysisData(
            sessionKey=session_key,
            meetingKey=meeting_key,
            sessionName=session_name,
            sessionType=session_type,
            circuitName=circuit_name,
            country=country,
            year=year,
            status=session_status,
            dateStart=date_start,
            dateEnd=date_end,
            gmtOffset=gmt_offset,
            compounds=[],
            stints=[],
            drivers=[],
            selectedDriver=None,
            comparison=None,
            filteringPolicy={},
        )
        await cache.set(cache_key, (payload, note), min(cfg.ttl_sessions, 120))
        return payload, note

    # Step 2: Fetch drivers, stints, laps, pits concurrently for Live/Completed/Archived sessions
    sub_keys = ["drivers", "stints", "laps", "pits"]
    sub_tasks = [
        asyncio.create_task(get_session_drivers(session_key)),
        asyncio.create_task(get_session_stints(session_key)),
        asyncio.create_task(get_session_laps(session_key)),
        asyncio.create_task(get_session_pits(session_key)),
    ]

    sub_results = await asyncio.gather(*sub_tasks, return_exceptions=True)
    drivers_res, stints_res, laps_res, pits_res = sub_results

    task_keys = ["sessions"] + sub_keys
    results = [sessions_res] + list(sub_results)

    # If critical upstream endpoints failed due to 429 rate-limiting or 502/504 errors, propagate failure
    for res in (sessions_res, drivers_res, stints_res, laps_res):
        if isinstance(res, HTTPException) and res.status_code == 429:
            raise res

    if isinstance(sessions_res, Exception) and isinstance(drivers_res, Exception):
        err = sessions_res if isinstance(sessions_res, HTTPException) else drivers_res
        if isinstance(err, HTTPException):
            raise err
        raise HTTPException(
            status_code=502,
            detail=f"OpenF1 upstream service unavailable: {err}",
        )

    drivers_raw = [r for r in drivers_res if isinstance(r, dict)] if isinstance(drivers_res, list) else []
    stints_raw = [r for r in stints_res if isinstance(r, dict)] if isinstance(stints_res, list) else []
    laps_raw = [r for r in laps_res if isinstance(r, dict)] if isinstance(laps_res, list) else []
    pits_raw = [r for r in pits_res if isinstance(r, dict)] if isinstance(pits_res, list) else []

    # If sessions, drivers, and stints are all empty, session key does not exist
    if not sessions_raw and not drivers_raw and not stints_raw:
        raise HTTPException(
            status_code=404,
            detail=f"OpenF1: No session records found for session key {session_key}",
        )

    failed_sources = [k for k, res in zip(task_keys, results) if isinstance(res, Exception)]
    partial_note = None
    if failed_sources:
        partial_note = f"Partial tyre data: unavailable upstream sources ({', '.join(failed_sources)})"
    elif not stints_raw:
        partial_note = "No tyre stint records recorded for this session."
    elif not laps_raw:
        partial_note = "Stint records loaded, but no lap-by-lap timing records were returned for this session."

    # Drivers list & maps
    driver_by_num: dict[int, dict[str, Any]] = {}
    driver_by_code: dict[str, dict[str, Any]] = {}
    drivers_list: list[dict[str, Any]] = []

    if isinstance(drivers_raw, list):
        for d in drivers_raw:
            num = d.get("driver_number")
            code = (d.get("name_acronym") or "").upper()
            if num is None or not code:
                continue
            color = d.get("team_colour") or "6b7280"
            if not color.startswith("#"):
                color = "#" + color
            d_entry = {
                "number": int(num),
                "code": code,
                "name": d.get("full_name") or d.get("broadcast_name") or code,
                "teamName": d.get("team_name") or "Team",
                "teamColor": color,
            }
            driver_by_num[int(num)] = d_entry
            driver_by_code[code] = d_entry
            drivers_list.append(d_entry)

    # Sort drivers alphabetically by acronym
    drivers_list.sort(key=lambda d: d["code"])

    # Group raw stints, laps, pits by driver_number
    stints_by_num: dict[int, list[dict[str, Any]]] = {}
    if isinstance(stints_raw, list):
        for st in stints_raw:
            dn = st.get("driver_number")
            if dn is not None:
                stints_by_num.setdefault(int(dn), []).append(st)

    laps_by_num: dict[int, list[dict[str, Any]]] = {}
    if isinstance(laps_raw, list):
        for l in laps_raw:
            dn = l.get("driver_number")
            if dn is not None:
                laps_by_num.setdefault(int(dn), []).append(l)

    pits_by_num: dict[int, list[dict[str, Any]]] = {}
    if isinstance(pits_raw, list):
        for p in pits_raw:
            dn = p.get("driver_number")
            if dn is not None:
                pits_by_num.setdefault(int(dn), []).append(p)

    # Global session compound overview & all driver stints
    compound_stints_map: dict[str, list[int]] = {}  # comp -> list of lap lengths
    compound_drivers_map: dict[str, set[int]] = {}  # comp -> set of driver numbers
    all_stint_details: list[TyreStintDetail] = []

    # Map pit stops by (driver_number, lap_number)
    pit_duration_by_driver_lap: dict[tuple[int, int], float] = {}
    if isinstance(pits_raw, list):
        for p in pits_raw:
            dn = p.get("driver_number")
            ln = p.get("lap_number")
            dur = p.get("pit_duration")
            if dn is not None and ln is not None and dur is not None:
                try:
                    pit_duration_by_driver_lap[(int(dn), int(ln))] = float(dur)
                except (ValueError, TypeError):
                    pass

    for dn, s_list in stints_by_num.items():
        d_meta = driver_by_num.get(dn, {
            "code": f"#{dn}",
            "number": dn,
            "name": f"Driver #{dn}",
            "teamName": "Unknown",
            "teamColor": "#6b7280",
        })
        sorted_s = sorted(s_list, key=lambda s: s.get("stint_number", 0))
        for st in sorted_s:
            s_no = st.get("stint_number", len(all_stint_details) + 1)
            raw_c = st.get("compound")
            comp = _compound(raw_c) or "?"
            comp_name = _COMPOUND_NAMES.get(comp, comp)
            s_start = int(st.get("lap_start", 1) or 1)
            s_end = int(st.get("lap_end", s_start) or s_start)
            l_count = max(0, s_end - s_start + 1)
            t_age = st.get("tyre_age_at_start")
            if t_age is not None:
                try:
                    t_age = int(t_age)
                except (ValueError, TypeError):
                    t_age = None

            pit_dur = pit_duration_by_driver_lap.get((dn, s_end))

            detail = TyreStintDetail(
                driverCode=d_meta["code"],
                driverNumber=dn,
                driverName=d_meta["name"],
                teamName=d_meta["teamName"],
                teamColor=d_meta["teamColor"],
                stintNumber=s_no,
                compound=comp,
                compoundName=comp_name,
                startLap=s_start,
                endLap=s_end,
                lapsCount=l_count,
                tyreAgeAtStart=t_age,
                pitDuration=pit_dur,
            )
            all_stint_details.append(detail)

            # Accumulate global compound stats
            compound_stints_map.setdefault(comp, []).append(l_count)
            compound_drivers_map.setdefault(comp, set()).add(dn)

    # Sort all stints by driver acronym then stintNumber
    all_stint_details.sort(key=lambda s: (s.driverCode, s.stintNumber))

    # Build Compound Overview objects
    comp_order = ["S", "M", "H", "I", "W", "?"]
    compounds_overview: list[TyreCompoundOverview] = []
    found_comps = sorted(compound_stints_map.keys(), key=lambda c: comp_order.index(c) if c in comp_order else 99)

    for c in found_comps:
        lengths = compound_stints_map[c]
        total_l = sum(lengths)
        s_count = len(lengths)
        d_count = len(compound_drivers_map.get(c, set()))
        avg_l = round(total_l / s_count, 1) if s_count > 0 else None

        compounds_overview.append(
            TyreCompoundOverview(
                compound=c,
                name=_COMPOUND_NAMES.get(c, c),
                color=_COMPOUND_COLORS.get(c, "#9ca3af"),
                stintsCount=s_count,
                driversCount=d_count,
                totalLaps=total_l,
                avgStintLength=avg_l,
            )
        )

    # Select primary driver
    selected_code = (driver_code or "").upper()
    if not selected_code or selected_code not in driver_by_code:
        # Default to first driver who has recorded stints
        stint_driver_codes = [s.driverCode for s in all_stint_details]
        if stint_driver_codes:
            selected_code = stint_driver_codes[0]
        elif drivers_list:
            selected_code = drivers_list[0]["code"]
        else:
            selected_code = ""

    selected_summary: Optional[TyreDriverSummary] = None
    if selected_code and selected_code in driver_by_code:
        d1_info = driver_by_code[selected_code]
        dn1 = d1_info["number"]
        selected_summary = _build_driver_summary(
            d1_info,
            stints_by_num.get(dn1, []),
            laps_by_num.get(dn1, []),
            pits_by_num.get(dn1, []),
        )

    # Comparison driver
    comp_code = (compare_code or "").upper()
    compare_summary: Optional[TyreDriverSummary] = None
    if comp_code and comp_code in driver_by_code and comp_code != selected_code:
        d2_info = driver_by_code[comp_code]
        dn2 = d2_info["number"]
        compare_summary = _build_driver_summary(
            d2_info,
            stints_by_num.get(dn2, []),
            laps_by_num.get(dn2, []),
            pits_by_num.get(dn2, []),
        )

    comparison_block: Optional[TyreComparison] = None
    if selected_summary:
        h2h: dict[str, Any] = {}
        if compare_summary:
            # Compare shared compounds
            shared_c = [c for c in selected_summary.compoundsUsed if c in compare_summary.compoundsUsed]
            comp_diffs = {}
            for sc in shared_c:
                p1 = selected_summary.paceByCompound.get(sc, {}).get("meanLapSec")
                p2 = compare_summary.paceByCompound.get(sc, {}).get("meanLapSec")
                if p1 is not None and p2 is not None:
                    comp_diffs[sc] = {
                        "compound": sc,
                        "compoundName": _COMPOUND_NAMES.get(sc, sc),
                        "driver1MeanSec": p1,
                        "driver2MeanSec": p2,
                        "deltaSec": round(p1 - p2, 3),
                        "fasterDriver": selected_summary.driverCode if p1 < p2 else compare_summary.driverCode,
                    }

            deg_diff = None
            if selected_summary.overallDegradationSecPerLap is not None and compare_summary.overallDegradationSecPerLap is not None:
                deg_diff = round(selected_summary.overallDegradationSecPerLap - compare_summary.overallDegradationSecPerLap, 4)

            h2h = {
                "sharedCompounds": shared_c,
                "compoundPaceDelta": comp_diffs,
                "pitDelta": selected_summary.totalPits - compare_summary.totalPits,
                "stintCountDelta": len(selected_summary.stints) - len(compare_summary.stints),
                "degradationDeltaSecPerLap": deg_diff,
            }

        comparison_block = TyreComparison(
            driver1=selected_summary,
            driver2=compare_summary,
            headToHead=h2h,
        )

    pct_label = int(round(cfg.tyre_outlier_threshold_ratio * 100))
    filtering_policy = {
        "pitLaps": "Excluded: Pit in-laps and pit out-laps include pit lane transit time and are non-representative.",
        "startLap": "Excluded: Lap 1 is excluded from pace and degradation regression due to standing start launch delay and grid bunching.",
        "outlierLaps": f"Excluded: Laps exceeding {pct_label}% of the stint median lap time are filtered out as pace outliers (e.g. slow laps, traffic, or unconfirmed interruptions) unless confirmed by race-control data.",
        "degradationThreshold": "Requires at least 4 valid clean laps in a stint to compute a statistically defensible pace degradation slope.",
        "degradationDisclaimer": "Degradation slope represents observed lap time delta in seconds per lap over clean laps. Observed pace is influenced by tyre wear, fuel burn-off (~0.035s/lap advantage), track rubbering-in, dirty air, and driver tyre management. It does not measure physical rubber wear percentage.",
    }

    payload = TyreAnalysisData(
        sessionKey=session_key,
        meetingKey=meeting_key,
        sessionName=session_name,
        sessionType=session_type,
        circuitName=circuit_name,
        country=country,
        year=year,
        status=session_status,
        dateStart=date_start,
        dateEnd=date_end,
        gmtOffset=gmt_offset,
        compounds=compounds_overview,
        stints=all_stint_details,
        drivers=drivers_list,
        selectedDriver=selected_summary,
        comparison=comparison_block,
        filteringPolicy=filtering_policy,
    )

    # Caching policy: do not cache when any upstream source failed
    ttl = cfg.ttl_results if session_status == "Completed" else cfg.ttl_timing_live
    if not failed_sources:
        await cache.set(cache_key, (payload, partial_note), ttl)

    return payload, partial_note


# ---------------------------------------------------------------------------
# Health ping
# ---------------------------------------------------------------------------

async def ping() -> tuple[bool, Optional[float]]:
    """Check OpenF1 reachability. Returns (ok, latency_ms)."""
    import time
    cfg = get_settings()
    try:
        t0 = time.monotonic()
        await rate_limiter.acquire()
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(f"{cfg.openf1_base_url}/sessions", params={"year": 2024, "session_key": "latest"})
        latency = (time.monotonic() - t0) * 1000
        return resp.status_code < 500, latency
    except Exception:
        return False, None
