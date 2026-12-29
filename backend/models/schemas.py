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
    season: Optional[int] = None
    weekendStart: Optional[str] = None
    weekendEnd: Optional[str] = None
    sprint: bool = False
    raceTime: Optional[str] = None
    raceStartLocal: Optional[str] = None
    timezone: Optional[str] = None
    eventType: str = "grand_prix"
    lat: Optional[float] = None
    lng: Optional[float] = None
    locality: Optional[str] = None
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
    timezone: Optional[str] = None
    sprint: bool = False
    weekendStart: Optional[str] = None
    weekendEnd: Optional[str] = None
    raceStartLocal: Optional[str] = None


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
    meetingKey: Optional[int] = None
    sessionName: str
    circuitName: str
    location: Optional[str] = None
    sessionType: str
    year: int
    dateStart: Optional[str] = None
    dateEnd: Optional[str] = None
    gmtOffset: Optional[str] = None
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
    country: Optional[str] = None
    status: Optional[str] = None
    dateStart: Optional[str] = None
    dateEnd: Optional[str] = None
    gmtOffset: Optional[str] = None
    trackStatus: str = "Unknown"
    trackStatusCode: str = ""
    currentLap: Optional[int] = None
    totalLaps: Optional[int] = None
    scheduledLaps: Optional[int] = None
    lastRecordedLap: Optional[int] = None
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
    rainProbability: Optional[float] = None
    weatherCode: Optional[int] = None
    condition: Optional[str] = None
    forecast: list[dict] = []


# ---------------------------------------------------------------------------
# Tyre Analysis
# ---------------------------------------------------------------------------

class TyreCompoundOverview(BaseModel):
    compound: str
    name: str
    color: str
    stintsCount: int
    driversCount: int
    totalLaps: int
    avgStintLength: Optional[float] = None


class TyreStintDetail(BaseModel):
    driverCode: str
    driverNumber: int
    driverName: str
    teamName: str
    teamColor: str
    stintNumber: int
    compound: str
    compoundName: str
    startLap: int
    endLap: int
    lapsCount: int
    tyreAgeAtStart: Optional[int] = None
    pitDuration: Optional[float] = None


class TyreLapData(BaseModel):
    lap: int
    timeSec: Optional[float] = None
    timeStr: Optional[str] = None
    compound: str
    tyreAge: int
    stintNumber: int
    isValid: bool
    filterReason: Optional[str] = None


class TyrePaceStint(BaseModel):
    stintNumber: int
    compound: str
    compoundName: str
    startLap: int
    endLap: int
    totalLaps: int
    validLaps: int
    meanLapSec: Optional[float] = None
    meanLapStr: Optional[str] = None
    medianLapSec: Optional[float] = None
    medianLapStr: Optional[str] = None
    stdDevSec: Optional[float] = None
    consistencyCV: Optional[float] = None
    degradationSlopeSecPerLap: Optional[float] = None
    laps: list[TyreLapData] = []


class TyreDriverSummary(BaseModel):
    driverCode: str
    driverNumber: int
    driverName: str
    teamName: str
    teamColor: str
    stints: list[TyreStintDetail] = []
    compoundsUsed: list[str] = []
    totalPits: int = 0
    avgStintLaps: Optional[float] = None
    paceByStint: list[TyrePaceStint] = []
    paceByCompound: dict[str, Any] = {}
    overallDegradationSecPerLap: Optional[float] = None


class TyreComparison(BaseModel):
    driver1: TyreDriverSummary
    driver2: Optional[TyreDriverSummary] = None
    headToHead: dict[str, Any] = {}


class TyreAnalysisData(BaseModel):
    sessionKey: int
    meetingKey: Optional[int] = None
    sessionName: str
    sessionType: str
    circuitName: str
    country: str
    year: int
    status: str
    dateStart: Optional[str] = None
    dateEnd: Optional[str] = None
    gmtOffset: Optional[str] = None
    compounds: list[TyreCompoundOverview] = []
    stints: list[TyreStintDetail] = []
    drivers: list[dict[str, Any]] = []
    selectedDriver: Optional[TyreDriverSummary] = None
    comparison: Optional[TyreComparison] = None
    filteringPolicy: dict[str, str] = {}


# ---------------------------------------------------------------------------
# Strategy Lab
# ---------------------------------------------------------------------------

class StrategyStint(BaseModel):
    stintNumber: int
    compound: str
    compoundName: str
    startLap: int
    endLap: int
    lapsCount: int
    tyreAgeAtStart: Optional[int] = None
    pitLap: Optional[int] = None
    pitDuration: Optional[float] = None
    meanLapSec: Optional[float] = None
    meanLapStr: Optional[str] = None


class DriverStrategyProfile(BaseModel):
    driverCode: str
    driverNumber: int
    driverName: str
    teamName: str
    teamColor: str
    position: Optional[int] = None
    status: Optional[str] = None
    totalLaps: int = 0
    totalPits: int = 0
    strategyType: str = "0-stop"
    compoundSequence: list[str] = []
    stints: list[StrategyStint] = []


class StrategyPatternSummary(BaseModel):
    strategyType: str
    pitStops: int
    driverCount: int
    drivers: list[str] = []
    commonSequences: list[str] = []
    avgPitDurationSec: Optional[float] = None
    bestFinishPos: Optional[int] = None


class StrategyInsight(BaseModel):
    category: str = "fact"  # "fact" | "observation"
    text: str


class SessionStrategyData(BaseModel):
    sessionKey: int
    meetingKey: Optional[int] = None
    sessionName: str
    sessionType: str
    circuitName: str
    country: str
    year: int
    status: str
    dateStart: Optional[str] = None
    dateEnd: Optional[str] = None
    gmtOffset: Optional[str] = None
    raceLaps: Optional[int] = None
    typicalPitLossSec: Optional[float] = None
    typicalBaseLapSec: Optional[float] = None
    compoundsUsed: list[str] = []
    drivers: list[dict[str, Any]] = []
    driverStrategies: list[DriverStrategyProfile] = []
    patternComparison: list[StrategyPatternSummary] = []
    insights: list[StrategyInsight] = []
    pitDataAvailable: bool = False
    tyreDataAvailable: bool = False


class StrategySimInput(BaseModel):
    name: str = "Strategy A"
    raceLaps: int
    startingCompound: str = "M"
    pitLaps: list[int] = []
    compoundsAfterStop: list[str] = []
    pitLossSec: float = 22.0
    baseLapSec: Optional[float] = None
    compoundOffsets: Optional[dict[str, float]] = None
    degPerLap: Optional[dict[str, float]] = None
    fuelEffectPerLap: float = 0.035


class StrategySimulateRequest(BaseModel):
    strategies: list[StrategySimInput]


class SimulatedStintResult(BaseModel):
    stintNumber: int
    compound: str
    compoundName: str
    startLap: int
    endLap: int
    lapsCount: int
    optimalLifeLaps: Optional[int] = None
    exceedsOptimalLife: bool = False
    estimatedStintTimeSec: Optional[float] = None
    avgLapSec: Optional[float] = None
    lapTimes: list[dict[str, Any]] = []


class SimulatedStrategyResult(BaseModel):
    name: str
    raceLaps: int
    pitStops: int
    pitLaps: list[int] = []
    compoundSequence: list[str] = []
    stints: list[SimulatedStintResult] = []
    hasPaceAssumptions: bool = False
    totalPitLossSec: float = 0.0
    estimatedTotalTimeSec: Optional[float] = None
    estimatedTotalTimeStr: Optional[str] = None
    deltaToFastestSec: Optional[float] = None
    fiaTwoCompoundCompliant: bool = True
    cliffRisk: str = "low"
    formulaDescription: str
    assumptions: list[str] = []
    label: str = "SIMULATED STRATEGY — NOT OFFICIAL RACE DATA"


class StrategySimulateResponseData(BaseModel):
    results: list[SimulatedStrategyResult] = []
    fastestStrategy: Optional[str] = None
    crossoverLap: Optional[int] = None
    lapDeltas: list[dict[str, Any]] = []
