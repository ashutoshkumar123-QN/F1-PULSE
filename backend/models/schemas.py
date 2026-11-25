"""
F1 PULSE Backend — Pydantic response schemas.
All API responses wrap data in the standard envelope:
  { "data": ..., "meta": { "source": "backend", "fetchedAt": ISO, "note": null } }
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from pydantic import BaseModel, Field


# ---------------------------------------------------------------------------
# Standard envelope
# ---------------------------------------------------------------------------

class MetaBlock(BaseModel):
    source: str = "backend"
    fetchedAt: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    note: Optional[str] = None


class ApiResponse(BaseModel):
    data: Any
    meta: MetaBlock = Field(default_factory=MetaBlock)


# ---------------------------------------------------------------------------
# Health
# ---------------------------------------------------------------------------

class ProviderStatus(BaseModel):
    name: str
    ok: bool
    latencyMs: Optional[float] = None
    error: Optional[str] = None


class HealthData(BaseModel):
    status: str  # "ok" | "degraded"
    version: str
    providers: list[ProviderStatus]


# ---------------------------------------------------------------------------
# Season summary
# ---------------------------------------------------------------------------

class SeasonSummaryData(BaseModel):
    season: int
    totalRaces: int
    completedRaces: int
    drivers: int
    constructors: int


# ---------------------------------------------------------------------------
# Standings
# ---------------------------------------------------------------------------

class DriverStanding(BaseModel):
    position: int
    code: str
    number: Optional[str] = None
    firstName: str
    lastName: str
    name: str
    nationality: Optional[str] = None
    dob: Optional[str] = None
    driverId: str
    teamId: Optional[str] = None
    points: float
    wins: int
    podiums: Optional[int] = None
    positionChange: int = 0


class ConstructorStanding(BaseModel):
    position: int
    id: str
    name: str
    short: Optional[str] = None
    color: Optional[str] = None
    points: float
    wins: int
    positionChange: int = 0


# ---------------------------------------------------------------------------
# Calendar
# ---------------------------------------------------------------------------

class CalendarRace(BaseModel):
    round: int
    name: str
    country: str
    circuit: str
    date: str
    status: str  # "completed" | "upcoming" | "next"
    raw: Optional[dict] = None


# ---------------------------------------------------------------------------
# Next race
# ---------------------------------------------------------------------------

class SessionEntry(BaseModel):
    name: str
    start: str


class NextRaceData(BaseModel):
    round: int
    name: str
    country: str
    circuit: str
    locality: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    raceDate: str
    sessions: list[SessionEntry] = []
    lengthKm: Optional[float] = None
    laps: Optional[int] = None
    status: str = "upcoming"


# ---------------------------------------------------------------------------
# Driver race (lap/stint data from OpenF1)
# ---------------------------------------------------------------------------

class LapEntry(BaseModel):
    lap: int
    time: Optional[float] = None
    compound: Optional[str] = None
    tyreAge: Optional[int] = None
    pit: bool = False


class StintEntry(BaseModel):
    compound: str
    startLap: int
    endLap: int


class DriverRaceData(BaseModel):
    code: str
    laps: list[LapEntry] = []
    stints: list[StintEntry] = []
    averageLap: Optional[float] = None
    fastestLap: Optional[float] = None
    sectorAverages: list[Optional[float]] = [None, None, None]
    consistency: Optional[float] = Field(None, description="Pace Coefficient of Variation %: (std_dev / mean) * 100 over clean laps. Lower percentage indicates greater consistency.")


# ---------------------------------------------------------------------------
# Driver season results (Jolpica)
# ---------------------------------------------------------------------------

class DriverRaceResult(BaseModel):
    round: int
    raceName: str
    circuit: str
    country: str
    grid: Optional[int] = None
    position: Optional[int] = None
    positionText: str
    points: float
    status: str
    fastestLap: Optional[str] = None
    fastestLapRank: Optional[int] = None


# ---------------------------------------------------------------------------
# Live timing
# ---------------------------------------------------------------------------

class TimingSession(BaseModel):
    sessionKey: int
    sessionName: str
    circuitName: str
    sessionType: str
    year: int
    dateStart: Optional[str] = None
    country: Optional[str] = None
    status: Optional[str] = None


class SectorBestEntry(BaseModel):
    time: Optional[str] = None
    driver: Optional[str] = None
    team: Optional[str] = None


class SectorBests(BaseModel):
    s1: SectorBestEntry = Field(default_factory=SectorBestEntry)
    s2: SectorBestEntry = Field(default_factory=SectorBestEntry)
    s3: SectorBestEntry = Field(default_factory=SectorBestEntry)


class TimingDriver(BaseModel):
    position: Optional[int] = None
    number: Optional[str] = None
    code: Optional[str] = None
    name: Optional[str] = None
    teamId: Optional[str] = None
    teamName: Optional[str] = None
    teamColor: Optional[str] = None
    lap: Optional[int] = None
    lastLap: Optional[str] = None
    lastLapSec: Optional[float] = None
    s1: Optional[str] = None
    s1Status: str = "normal"
    s2: Optional[str] = None
    s2Status: str = "normal"
    s3: Optional[str] = None
    s3Status: str = "normal"
    gap: Optional[str] = None
    interval: Optional[str] = None
    compound: Optional[str] = None
    tyreAge: Optional[int] = None
    pitCount: Optional[int] = None
    pitStatus: str = ""
    inPit: bool = False
    retired: bool = False


class TimingSessionInfo(BaseModel):
    sessionName: Optional[str] = None
    circuitName: Optional[str] = None
    sessionType: Optional[str] = None
    trackStatus: str = "Unknown"
    trackStatusCode: str = ""
    currentLap: Optional[int] = None
    totalLaps: Optional[int] = None
    elapsedTime: Optional[str] = None
    remainingTime: Optional[str] = None
    fastestDriver: Optional[str] = None
    fastestLapTime: Optional[str] = None
    airTemp: Optional[float] = None
    trackTemp: Optional[float] = None
    humidity: Optional[float] = None
    windSpeed: Optional[float] = None


class RaceControlEvent(BaseModel):
    id: str
    time: Optional[str] = None
    lap: Optional[int] = None
    flag: Optional[str] = None
    message: str
    severity: str = "info"


class TimingFeedData(BaseModel):
    session: TimingSessionInfo
    drivers: list[TimingDriver] = []
    raceControl: list[RaceControlEvent] = []
    sectorBest: SectorBests = Field(default_factory=SectorBests)


# ---------------------------------------------------------------------------
# Weather
# ---------------------------------------------------------------------------

class WeatherData(BaseModel):
    airTemp: Optional[float] = None
    trackTemp: Optional[float] = None
    humidity: Optional[float] = None
    windSpeed: Optional[float] = None
    windDirection: Optional[float] = None
    precipitation: Optional[float] = None
    weatherCode: Optional[int] = None
    condition: Optional[str] = None
    forecast: list[dict] = []
