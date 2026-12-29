"""
F1 PULSE Backend — Jolpica F1 API service adapter.
Jolpica mirrors the Ergast API schema at https://api.jolpi.ca/ergast/f1
"""
from __future__ import annotations

import httpx
from fastapi import HTTPException

from cache import cache
from config import get_settings
from data.season_2027 import CALENDAR_2027, PRE_SEASON_TESTING_2027
from models.schemas import (
    CalendarRace,
    ConstructorStanding,
    DriverRaceResult,
    DriverStanding,
    NextRaceData,
    SeasonSummaryData,
    SessionEntry,
)

# ---------------------------------------------------------------------------
# Team ID → short name mapping  (matches frontend mockData teamOf())
# ---------------------------------------------------------------------------
_TEAM_SHORT: dict[str, str] = {
    "mclaren": "MCL",
    "red_bull": "RBR",
    "mercedes": "MER",
    "ferrari": "FER",
    "williams": "WIL",
    "aston_martin": "AMR",
    "audi": "AUD",
    "rb": "RB",
    "haas": "HAA",
    "alpine": "ALP",
    "cadillac": "CAD",
    "sauber": "SAU",
    "alfa": "ALF",
    "alphatauri": "AT",
    "racing_point": "RP",
    "renault": "REN",
    "toro_rosso": "STR",
}

_TEAM_COLOR: dict[str, str] = {
    "mclaren": "#FF8000",
    "red_bull": "#3671C6",
    "mercedes": "#27F4D2",
    "ferrari": "#E8002D",
    "williams": "#64C4FF",
    "aston_martin": "#229971",
    "audi": "#6B6B6B",
    "rb": "#6692FF",
    "haas": "#B6BABD",
    "alpine": "#FF87BC",
    "cadillac": "#FFFFFF",
    "sauber": "#52E252",
    "alfa": "#900000",
    "alphatauri": "#5E8FAA",
    "racing_point": "#F596C8",
    "renault": "#FFF500",
    "toro_rosso": "#469BFF",
}


_CIRCUIT_TIMEZONES = {
    "bahrain": "Asia/Bahrain",
    "saudi arabia": "Asia/Riyadh",
    "australia": "Australia/Melbourne",
    "japan": "Asia/Tokyo",
    "china": "Asia/Shanghai",
    "miami": "America/New_York",
    "united states": "America/Chicago",
    "italy": "Europe/Rome",
    "monaco": "Europe/Monaco",
    "canada": "America/Toronto",
    "portugal": "Europe/Lisbon",
    "spain": "Europe/Madrid",
    "austria": "Europe/Vienna",
    "uk": "Europe/London",
    "great britain": "Europe/London",
    "united kingdom": "Europe/London",
    "hungary": "Europe/Budapest",
    "belgium": "Europe/Brussels",
    "netherlands": "Europe/Amsterdam",
    "azerbaijan": "Asia/Baku",
    "turkey": "Europe/Istanbul",
    "singapore": "Asia/Singapore",
    "mexico": "America/Mexico_City",
    "brazil": "America/Sao_Paulo",
    "las vegas": "America/Los_Angeles",
    "qatar": "Asia/Qatar",
    "uae": "Asia/Dubai",
    "united arab emirates": "Asia/Dubai",
    "abu dhabi": "Asia/Dubai",
}

_DRIVER_CODE_TO_ID = {
    "VER": "max_verstappen",
    "NOR": "norris",
    "LEC": "leclerc",
    "PIA": "piastri",
    "SAI": "sainz",
    "HAM": "hamilton",
    "RUS": "russell",
    "PER": "perez",
    "ALO": "alonso",
    "GAS": "gasly",
    "OCO": "ocon",
    "TSU": "tsunoda",
    "STR": "stroll",
    "ALB": "albon",
    "HUL": "hulkenberg",
    "RIC": "ricciardo",
    "BOT": "bottas",
    "ZHO": "zhou",
    "MAG": "magnussen",
    "SAR": "sargeant",
    "LAW": "lawson",
    "COL": "colapinto",
    "BEA": "bearman",
    "ANT": "antonelli",
    "DOO": "doohan",
    "BOR": "bortoleto",
    "HAD": "hadjar",
}


def _team_id(constructor_id: str) -> str:
    """Normalize Jolpica constructorId to a stable team ID."""
    return constructor_id.lower()


def _short(cid: str) -> str:
    return _TEAM_SHORT.get(cid, cid.upper()[:3])


def _color(cid: str) -> str:
    return _TEAM_COLOR.get(cid, "#808080")


def _status_label(result: dict) -> str:
    status = result.get("status", "")
    if status == "Finished":
        return "Finished"
    if "Lap" in status:
        return status  # e.g. "+1 Lap"
    if status in ("Disqualified",):
        return "DSQ"
    return status or "Unknown"


async def _get(path: str, timeout: float | None = None) -> dict:
    cfg = get_settings()
    t = timeout or cfg.http_timeout
    url = f"{cfg.jolpica_base_url}{path}.json"
    try:
        async with httpx.AsyncClient(timeout=t) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            return resp.json()
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail=f"Jolpica timed out: {url}")
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == 404:
            raise HTTPException(status_code=404, detail="Jolpica: resource not found")
        raise HTTPException(status_code=502, detail=f"Jolpica error {exc.response.status_code}")
    except httpx.RequestError as exc:
        raise HTTPException(status_code=502, detail=f"Jolpica unreachable: {exc}")


# ---------------------------------------------------------------------------
# Standings
# ---------------------------------------------------------------------------

async def get_driver_standings(season: str) -> list[DriverStanding]:
    resolved = _resolve_season(season)
    cache_key = f"jolpica:standings:drivers:{resolved}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    try:
        data = await _get(f"/{resolved}/driverStandings")
    except HTTPException as exc:
        if resolved == "2027" and exc.status_code in (404, 502, 504):
            return []
        raise
    lists = data.get("MRData", {}).get("StandingsTable", {}).get("StandingsLists", [])
    table = lists[0].get("DriverStandings", []) if lists else []

    result: list[DriverStanding] = []
    for entry in table:
        driver = entry.get("Driver", {})
        constructors = entry.get("Constructors", [])
        constructor_id = constructors[0].get("constructorId", "") if constructors else ""
        tid = _team_id(constructor_id)
        result.append(
            DriverStanding(
                position=int(entry.get("position", 0)),
                code=driver.get("code", "???"),
                number=driver.get("permanentNumber"),
                firstName=driver.get("givenName", ""),
                lastName=driver.get("familyName", ""),
                name=f"{driver.get('givenName', '')} {driver.get('familyName', '')}".strip(),
                nationality=driver.get("nationality"),
                dob=driver.get("dateOfBirth"),
                driverId=driver.get("driverId", ""),
                teamId=tid,
                points=float(entry.get("points", 0)),
                wins=int(entry.get("wins", 0)),
                podiums=None,
                positionChange=0,
            )
        )

    await cache.set(cache_key, result, get_settings().ttl_standings)
    return result


async def get_constructor_standings(season: str) -> list[ConstructorStanding]:
    resolved = _resolve_season(season)
    cache_key = f"jolpica:standings:constructors:{resolved}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    try:
        data = await _get(f"/{resolved}/constructorStandings")
    except HTTPException as exc:
        if resolved == "2027" and exc.status_code in (404, 502, 504):
            return []
        raise
    lists = data.get("MRData", {}).get("StandingsTable", {}).get("StandingsLists", [])
    table = lists[0].get("ConstructorStandings", []) if lists else []

    result: list[ConstructorStanding] = []
    for entry in table:
        constructor = entry.get("Constructor", {})
        cid = _team_id(constructor.get("constructorId", ""))
        result.append(
            ConstructorStanding(
                position=int(entry.get("position", 0)),
                id=cid,
                name=constructor.get("name", ""),
                short=_short(cid),
                color=_color(cid),
                points=float(entry.get("points", 0)),
                wins=int(entry.get("wins", 0)),
                positionChange=0,
            )
        )

    await cache.set(cache_key, result, get_settings().ttl_standings)
    return result


def _resolve_season(season: str) -> str:
    return "2027" if str(season).strip().lower() == "current" else str(season).strip()


def _status_for_date(race_date: str, today: str, next_assigned: bool) -> tuple[str, bool]:
    if race_date < today:
        return "completed", next_assigned
    if not next_assigned:
        return "next", True
    return "upcoming", next_assigned


# ---------------------------------------------------------------------------
# Calendar
# ---------------------------------------------------------------------------

async def _fetch_jolpica_schedule_map(season: str) -> dict[int, dict]:
    """Optional provider enrichment: returns {round: raw_race_dict} or {} on failure."""
    try:
        data = await _get(f"/{season}")
        races = data.get("MRData", {}).get("RaceTable", {}).get("Races", [])
        return {int(r["round"]): r for r in races if str(r.get("round", "")).isdigit()}
    except Exception:
        return {}


async def get_schedule(season: str) -> list[CalendarRace]:
    resolved = _resolve_season(season)
    cache_key = f"jolpica:calendar:{resolved}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    from datetime import date as _date
    today = _date.today().isoformat()

    if resolved == "2027":
        provider_map = await _fetch_jolpica_schedule_map("2027")
        result: list[CalendarRace] = []
        next_assigned = False
        for item in CALENDAR_2027:
            status, next_assigned = _status_for_date(item["date"], today, next_assigned)
            p_race = provider_map.get(item["round"])
            race_time = item["raceTime"]
            if not race_time and p_race and p_race.get("time"):
                race_time = f"{item['date']}T{p_race['time']}"
            raw_block = {
                "locality": item["locality"],
                "lat": item["lat"],
                "lng": item["lng"],
                "time": (p_race.get("time") if p_race else None) or (race_time.split("T")[1] if race_time and "T" in race_time else None),
            }
            if p_race:
                raw_block["providerEnriched"] = True
            result.append(
                CalendarRace(
                    season=2027,
                    round=item["round"],
                    name=item["name"],
                    country=item["country"],
                    circuit=item["circuit"],
                    date=item["date"],
                    status=status,
                    weekendStart=item["weekendStart"],
                    weekendEnd=item["weekendEnd"],
                    sprint=item["sprint"],
                    raceTime=race_time,
                    raceStartLocal=item["raceStartLocal"],
                    timezone=item["timezone"],
                    eventType=item["eventType"],
                    lat=item["lat"],
                    lng=item["lng"],
                    locality=item["locality"],
                    raw=raw_block,
                )
            )
        await cache.set(cache_key, result, get_settings().ttl_calendar)
        return result

    data = await _get(f"/{resolved}")
    races = data.get("MRData", {}).get("RaceTable", {}).get("Races", [])

    result = []
    next_assigned = False
    for r in races:
        race_date = r.get("date", "")
        status, next_assigned = _status_for_date(race_date, today, next_assigned)

        result.append(
            CalendarRace(
                season=int(resolved) if resolved.isdigit() else None,
                round=int(r.get("round", 0)),
                name=r.get("raceName", ""),
                country=r.get("Circuit", {}).get("Location", {}).get("country", ""),
                circuit=r.get("Circuit", {}).get("circuitName", ""),
                date=race_date,
                status=status,
                sprint=bool(r.get("Sprint")),
                raw={
                    "locality": r.get("Circuit", {}).get("Location", {}).get("locality", ""),
                    "lat": r.get("Circuit", {}).get("Location", {}).get("lat"),
                    "lng": r.get("Circuit", {}).get("Location", {}).get("long"),
                    "time": r.get("time"),
                },
            )
        )

    await cache.set(cache_key, result, get_settings().ttl_calendar)
    return result


async def get_preseason_testing(season: str) -> CalendarRace | None:
    resolved = _resolve_season(season)
    if resolved != "2027":
        return None
    from datetime import date as _date
    today = _date.today().isoformat()
    t = PRE_SEASON_TESTING_2027
    if t["weekendEnd"] < today:
        status = "completed"
    elif t["weekendStart"] <= today <= t["weekendEnd"]:
        status = "next"
    else:
        status = "upcoming"
    return CalendarRace(
        season=2027,
        round=0,
        name=t["name"],
        country=t["country"],
        circuit=t["circuit"],
        date=t["date"],
        status=status,
        weekendStart=t["weekendStart"],
        weekendEnd=t["weekendEnd"],
        sprint=False,
        raceTime=None,
        raceStartLocal=None,
        timezone=t["timezone"],
        eventType="testing",
        lat=t["lat"],
        lng=t["lng"],
        locality=t["locality"],
        raw={"locality": t["locality"], "lat": t["lat"], "lng": t["lng"]},
    )


# ---------------------------------------------------------------------------
# Next race
# ---------------------------------------------------------------------------

async def get_next_race(season: str) -> NextRaceData:
    resolved = _resolve_season(season)
    cache_key = f"jolpica:next_race:{resolved}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    if resolved == "2027":
        from datetime import date as _date
        today = _date.today().isoformat()
        target = next((r for r in CALENDAR_2027 if r["date"] >= today), CALENDAR_2027[-1])
        is_completed = target["date"] < today

        sessions: list[SessionEntry] = []
        try:
            pdata = await _get("/2027/next")
            praces = pdata.get("MRData", {}).get("RaceTable", {}).get("Races", [])
            if praces and int(praces[0].get("round", 0)) == target["round"]:
                pr = praces[0]
                for field, label in [
                    ("FirstPractice", "Practice 1"),
                    ("SecondPractice", "Practice 2"),
                    ("ThirdPractice", "Practice 3"),
                    ("SprintQualifying", "Sprint Qualifying"),
                    ("Sprint", "Sprint Race"),
                    ("Qualifying", "Qualifying"),
                ]:
                    s = pr.get(field)
                    if s and s.get("date"):
                        start = s["date"] + ("T" + s["time"] if s.get("time") else "")
                        sessions.append(SessionEntry(name=label, start=start))
        except Exception:
            pass

        race_start = target["raceTime"] or target["date"]
        sessions.append(SessionEntry(name="Race", start=race_start))

        result = NextRaceData(
            round=target["round"],
            name=target["name"],
            country=target["country"],
            circuit=target["circuit"],
            locality=target["locality"],
            lat=target["lat"],
            lng=target["lng"],
            raceDate=race_start,
            sessions=sessions,
            status="completed" if is_completed else "upcoming",
            timezone=target["timezone"],
            sprint=target["sprint"],
            weekendStart=target["weekendStart"],
            weekendEnd=target["weekendEnd"],
            raceStartLocal=target["raceStartLocal"],
        )
        await cache.set(cache_key, result, get_settings().ttl_calendar)
        return result

    data = await _get(f"/{resolved}/next")
    races = data.get("MRData", {}).get("RaceTable", {}).get("Races", [])
    if not races:
        raise HTTPException(status_code=404, detail="No upcoming race found")

    r = races[0]
    circ = r.get("Circuit", {})
    loc = circ.get("Location", {})

    # Build sessions list from Jolpica schedule fields
    sessions: list[SessionEntry] = []
    session_map = [
        ("FirstPractice", "Practice 1"),
        ("SecondPractice", "Practice 2"),
        ("ThirdPractice", "Practice 3"),
        ("Sprint", "Sprint Race"),
        ("SprintShootout", "Sprint Shootout"),
        ("SprintQualifying", "Sprint Qualifying"),
        ("Qualifying", "Qualifying"),
    ]
    for field, label in session_map:
        s = r.get(field)
        if s and s.get("date"):
            start = s["date"] + ("T" + s["time"] if s.get("time") else "")
            sessions.append(SessionEntry(name=label, start=start))
    # Add race itself
    race_time = r.get("time", "")
    race_start = r["date"] + ("T" + race_time if race_time else "")
    sessions.append(SessionEntry(name="Race", start=race_start))

    country_lower = (loc.get("country") or "").strip().lower()
    circ_lower = (circ.get("circuitName") or "").strip().lower()
    loc_lower = (loc.get("locality") or "").strip().lower()
    tz = _CIRCUIT_TIMEZONES.get(country_lower) or _CIRCUIT_TIMEZONES.get(circ_lower) or _CIRCUIT_TIMEZONES.get(loc_lower)

    result = NextRaceData(
        round=int(r.get("round", 0)),
        name=r.get("raceName", ""),
        country=loc.get("country", ""),
        circuit=circ.get("circuitName", ""),
        locality=loc.get("locality"),
        lat=float(loc["lat"]) if loc.get("lat") else None,
        lng=float(loc["long"]) if loc.get("long") else None,
        raceDate=race_start,
        sessions=sessions,
        status="upcoming",
        timezone=tz,
    )

    await cache.set(cache_key, result, get_settings().ttl_calendar)
    return result


# ---------------------------------------------------------------------------
# Season summary
# ---------------------------------------------------------------------------

async def get_season_summary(season: str) -> SeasonSummaryData:
    resolved = _resolve_season(season)
    cache_key = f"jolpica:summary:{resolved}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    # Fetch schedule + both standings in parallel
    import asyncio
    from datetime import date as _date
    today = _date.today().isoformat()

    if resolved == "2027":
        drivers_task = asyncio.create_task(_get("/2027/driverStandings"))
        constructors_task = asyncio.create_task(_get("/2027/constructorStandings"))
        drivers_data, constructors_data = await asyncio.gather(
            drivers_task, constructors_task, return_exceptions=True
        )
        total = len(CALENDAR_2027)
        completed = sum(1 for r in CALENDAR_2027 if r["date"] < today)
        n_drivers = 0
        if not isinstance(drivers_data, Exception):
            stl = drivers_data.get("MRData", {}).get("StandingsTable", {}).get("StandingsLists", [])
            if stl:
                n_drivers = len(stl[0].get("DriverStandings", []))
        n_constructors = 0
        if not isinstance(constructors_data, Exception):
            stl = constructors_data.get("MRData", {}).get("StandingsTable", {}).get("StandingsLists", [])
            if stl:
                n_constructors = len(stl[0].get("ConstructorStandings", []))
        result = SeasonSummaryData(
            season=2027,
            totalRaces=total,
            completedRaces=completed,
            drivers=n_drivers,
            constructors=n_constructors,
        )
        await cache.set(cache_key, result, get_settings().ttl_calendar)
        return result

    schedule_task = asyncio.create_task(_get(f"/{resolved}"))
    drivers_task = asyncio.create_task(_get(f"/{resolved}/driverStandings"))
    constructors_task = asyncio.create_task(_get(f"/{resolved}/constructorStandings"))
    schedule_data, drivers_data, constructors_data = await asyncio.gather(
        schedule_task, drivers_task, constructors_task, return_exceptions=True
    )

    total = 0
    completed = 0
    if not isinstance(schedule_data, Exception):
        races = schedule_data.get("MRData", {}).get("RaceTable", {}).get("Races", [])
        total = len(races)
        completed = sum(1 for r in races if r.get("date", "") < today)

    n_drivers = 0
    if not isinstance(drivers_data, Exception):
        stl = drivers_data.get("MRData", {}).get("StandingsTable", {}).get("StandingsLists", [])
        if stl:
            n_drivers = len(stl[0].get("DriverStandings", []))

    n_constructors = 0
    if not isinstance(constructors_data, Exception):
        stl = constructors_data.get("MRData", {}).get("StandingsTable", {}).get("StandingsLists", [])
        if stl:
            n_constructors = len(stl[0].get("ConstructorStandings", []))

    result = SeasonSummaryData(
        season=int(season),
        totalRaces=total,
        completedRaces=completed,
        drivers=n_drivers,
        constructors=n_constructors,
    )

    await cache.set(cache_key, result, get_settings().ttl_calendar)
    return result


# ---------------------------------------------------------------------------
# Driver race results (season)
# ---------------------------------------------------------------------------

async def get_driver_results(driver_id: str, season: str) -> list[DriverRaceResult]:
    cache_key = f"jolpica:results:{season}:{driver_id}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    slug = _DRIVER_CODE_TO_ID.get(driver_id.upper(), driver_id)
    candidates = [slug] if slug == driver_id else [slug, driver_id]

    data = None
    for cand in candidates:
        try:
            cand_data = await _get(f"/{season}/drivers/{cand}/results")
            races = cand_data.get("MRData", {}).get("RaceTable", {}).get("Races", [])
            if races:
                data = cand_data
                break
            if data is None:
                data = cand_data
        except Exception:
            continue

    if data is None:
        data = await _get(f"/{season}/drivers/{driver_id}/results")

    races = data.get("MRData", {}).get("RaceTable", {}).get("Races", [])

    result: list[DriverRaceResult] = []
    for r in races:
        results_list = r.get("Results", [])
        if not results_list:
            continue
        res = results_list[0]
        fl_data = res.get("FastestLap", {})
        fl_time = fl_data.get("Time", {}).get("time") if fl_data else None
        fl_rank = int(fl_data.get("rank", 0)) if fl_data and fl_data.get("rank") else None

        grid = res.get("grid")
        pos = res.get("position")

        grid_val = int(grid) if (grid is not None and str(grid).isdigit() and int(grid) > 0) else None
        pos_val = int(pos) if (pos is not None and str(res.get("positionText", "")).isdigit() and int(pos) > 0) else None

        result.append(
            DriverRaceResult(
                round=int(r.get("round", 0)),
                raceName=r.get("raceName", ""),
                circuit=r.get("Circuit", {}).get("circuitName", ""),
                country=r.get("Circuit", {}).get("Location", {}).get("country", ""),
                grid=grid_val,
                position=pos_val,
                positionText=res.get("positionText", ""),
                points=float(res.get("points", 0)),
                status=_status_label(res),
                fastestLap=fl_time,
                fastestLapRank=fl_rank,
            )
        )

    await cache.set(cache_key, result, get_settings().ttl_results)
    return result
