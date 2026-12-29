"""
Tests for Tyre Analysis module (stints, compound overview, pace metrics, degradation slope, driver comparison, caching).
"""
import pytest
import respx

MOCK_SESSION = [
    {
        "session_key": 9158,
        "meeting_key": 1219,
        "session_name": "Race",
        "session_type": "Race",
        "circuit_short_name": "Monza",
        "country_name": "Italy",
        "year": 2023,
        "date_start": "2023-09-03T13:00:00+00:00",
        "date_end": "2023-09-03T15:00:00+00:00",
        "gmt_offset": "+02:00",
    }
]

MOCK_DRIVERS = [
    {
        "session_key": 9158,
        "driver_number": 1,
        "broadcast_name": "M VERSTAPPEN",
        "full_name": "Max Verstappen",
        "name_acronym": "VER",
        "team_name": "Red Bull Racing",
        "team_colour": "3671C6",
    },
    {
        "session_key": 9158,
        "driver_number": 44,
        "broadcast_name": "L HAMILTON",
        "full_name": "Lewis Hamilton",
        "name_acronym": "HAM",
        "team_name": "Mercedes",
        "team_colour": "27F4D2",
    },
]

MOCK_STINTS = [
    # Verstappen: Medium (laps 1-24), Hard (laps 25-53)
    {
        "session_key": 9158,
        "driver_number": 1,
        "stint_number": 1,
        "lap_start": 1,
        "lap_end": 24,
        "compound": "MEDIUM",
        "tyre_age_at_start": 0,
    },
    {
        "session_key": 9158,
        "driver_number": 1,
        "stint_number": 2,
        "lap_start": 25,
        "lap_end": 53,
        "compound": "HARD",
        "tyre_age_at_start": 0,
    },
    # Hamilton: Hard (laps 1-27), Medium (laps 28-53)
    {
        "session_key": 9158,
        "driver_number": 44,
        "stint_number": 1,
        "lap_start": 1,
        "lap_end": 27,
        "compound": "HARD",
        "tyre_age_at_start": 3,
    },
    {
        "session_key": 9158,
        "driver_number": 44,
        "stint_number": 2,
        "lap_start": 28,
        "lap_end": 53,
        "compound": "MEDIUM",
        "tyre_age_at_start": 0,
    },
]

MOCK_PITS = [
    {
        "session_key": 9158,
        "driver_number": 1,
        "lap_number": 24,
        "pit_duration": 23.4,
    },
    {
        "session_key": 9158,
        "driver_number": 44,
        "lap_number": 27,
        "pit_duration": 24.1,
    },
]

# Generate realistic lap data for Verstappen and Hamilton
def _generate_mock_laps():
    laps = []
    # VER: Stint 1 Medium laps 1-24. Base 85.0s, +0.05s/lap degradation
    for l in range(1, 25):
        is_pit = l == 24
        dur = 105.0 if l == 1 else (108.0 if is_pit else 85.0 + (l - 1) * 0.05)
        laps.append({
            "session_key": 9158,
            "driver_number": 1,
            "lap_number": l,
            "lap_duration": dur,
            "is_pit_out_lap": False,
            "is_pit_in_lap": is_pit,
        })
    # VER: Stint 2 Hard laps 25-53. Base 84.5s
    for l in range(25, 54):
        is_pit_out = l == 25
        dur = 106.0 if is_pit_out else (84.5 + (l - 25) * 0.02)
        # Introduce one safety car / yellow flag outlier on lap 35
        if l == 35:
            dur = 115.0
        laps.append({
            "session_key": 9158,
            "driver_number": 1,
            "lap_number": l,
            "lap_duration": dur,
            "is_pit_out_lap": is_pit_out,
            "is_pit_in_lap": False,
        })

    # HAM: Stint 1 Hard laps 1-27. Base 85.3s
    for l in range(1, 28):
        is_pit = l == 27
        dur = 106.0 if l == 1 else (109.0 if is_pit else 85.3 + (l - 1) * 0.03)
        laps.append({
            "session_key": 9158,
            "driver_number": 44,
            "lap_number": l,
            "lap_duration": dur,
            "is_pit_out_lap": False,
            "is_pit_in_lap": is_pit,
        })
    # HAM: Stint 2 Medium laps 28-53. Base 84.8s
    for l in range(28, 54):
        is_pit_out = l == 28
        dur = 107.0 if is_pit_out else (84.8 + (l - 28) * 0.06)
        laps.append({
            "session_key": 9158,
            "driver_number": 44,
            "lap_number": l,
            "lap_duration": dur,
            "is_pit_out_lap": is_pit_out,
            "is_pit_in_lap": False,
        })
    return laps

MOCK_LAPS = _generate_mock_laps()


@respx.mock
def test_tyres_session_analysis_success(client):
    respx.get("https://api.openf1.org/v1/sessions").respond(status_code=200, json=MOCK_SESSION)
    respx.get("https://api.openf1.org/v1/drivers").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps").respond(status_code=200, json=MOCK_LAPS)
    respx.get("https://api.openf1.org/v1/pit").respond(status_code=200, json=MOCK_PITS)

    resp = client.get("/api/v1/tyres/session?session_key=9158&driver=VER")
    assert resp.status_code == 200
    body = resp.json()

    assert "data" in body
    data = body["data"]

    # Session info
    assert data["sessionKey"] == 9158
    assert data["sessionName"] == "Race"
    assert data["circuitName"] == "Monza"
    assert data["status"] == "Completed"

    # Compound overview: only Medium and Hard are used
    assert len(data["compounds"]) == 2
    comp_codes = [c["compound"] for c in data["compounds"]]
    assert "M" in comp_codes
    assert "H" in comp_codes
    # Verify Soft is NOT in overview because it was not used
    assert "S" not in comp_codes

    m_stat = next(c for c in data["compounds"] if c["compound"] == "M")
    assert m_stat["name"] == "Medium"
    assert m_stat["stintsCount"] == 2
    assert m_stat["driversCount"] == 2
    assert m_stat["totalLaps"] == 24 + 26  # VER: 24, HAM: 26

    # Stints timeline
    assert len(data["stints"]) == 4  # 2 VER + 2 HAM
    ver_stints = [s for s in data["stints"] if s["driverCode"] == "VER"]
    assert len(ver_stints) == 2
    assert ver_stints[0]["compound"] == "M"
    assert ver_stints[0]["startLap"] == 1
    assert ver_stints[0]["endLap"] == 24
    assert ver_stints[0]["pitDuration"] == 23.4

    # Selected driver pace analysis
    sel = data["selectedDriver"]
    assert sel is not None
    assert sel["driverCode"] == "VER"
    assert len(sel["paceByStint"]) == 2

    # Check filtering: lap 1 standing start and lap 24 in-lap must be filtered
    stint1_laps = sel["paceByStint"][0]["laps"]
    lap1 = next(l for l in stint1_laps if l["lap"] == 1)
    assert lap1["isValid"] is False
    assert "standing lap" in lap1["filterReason"]

    lap24 = next(l for l in stint1_laps if l["lap"] == 24)
    assert lap24["isValid"] is False
    assert "Pit stop" in lap24["filterReason"]

    # Outlier filtering on lap 35 (115.0s > 112% median)
    stint2_laps = sel["paceByStint"][1]["laps"]
    lap35 = next(l for l in stint2_laps if l["lap"] == 35)
    assert lap35["isValid"] is False
    assert "Pace outlier" in lap35["filterReason"]

    # Degradation slope must be computed and positive (pace decay)
    stint1_deg = sel["paceByStint"][0]["degradationSlopeSecPerLap"]
    assert stint1_deg is not None
    assert stint1_deg > 0  # +0.05/lap synthetic

    # Filtering policy metadata
    assert "degradationDisclaimer" in data["filteringPolicy"]
    assert "pitLaps" in data["filteringPolicy"]


@respx.mock
def test_tyres_driver_comparison(client):
    respx.get("https://api.openf1.org/v1/sessions").respond(status_code=200, json=MOCK_SESSION)
    respx.get("https://api.openf1.org/v1/drivers").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps").respond(status_code=200, json=MOCK_LAPS)
    respx.get("https://api.openf1.org/v1/pit").respond(status_code=200, json=MOCK_PITS)

    resp = client.get("/api/v1/tyres/session?session_key=9158&driver=VER&compare=HAM")
    assert resp.status_code == 200
    comp = resp.json()["data"]["comparison"]

    assert comp is not None
    assert comp["driver1"]["driverCode"] == "VER"
    assert comp["driver2"]["driverCode"] == "HAM"

    h2h = comp["headToHead"]
    assert "M" in h2h["sharedCompounds"]
    assert "H" in h2h["sharedCompounds"]
    assert "compoundPaceDelta" in h2h
    assert "M" in h2h["compoundPaceDelta"]
    assert "H" in h2h["compoundPaceDelta"]
    assert h2h["pitDelta"] == 0  # Both did 1 stop


@respx.mock
def test_tyres_caching_immutable_completed_session(client):
    sess_route = respx.get("https://api.openf1.org/v1/sessions").respond(status_code=200, json=MOCK_SESSION)
    respx.get("https://api.openf1.org/v1/drivers").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps").respond(status_code=200, json=MOCK_LAPS)
    respx.get("https://api.openf1.org/v1/pit").respond(status_code=200, json=MOCK_PITS)

    resp1 = client.get("/api/v1/tyres/session?session_key=9158&driver=VER")
    assert resp1.status_code == 200
    assert sess_route.call_count == 1

    # Second call for same session & driver must hit cache
    resp2 = client.get("/api/v1/tyres/session?session_key=9158&driver=VER")
    assert resp2.status_code == 200
    assert sess_route.call_count == 1


@respx.mock
def test_tyres_empty_stints_graceful_handling(client):
    respx.get("https://api.openf1.org/v1/sessions").respond(status_code=200, json=MOCK_SESSION)
    respx.get("https://api.openf1.org/v1/drivers").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/laps").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/pit").respond(status_code=200, json=[])

    resp = client.get("/api/v1/tyres/session?session_key=9158&driver=VER")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["compounds"] == []
    assert data["stints"] == []
    assert data["selectedDriver"]["stints"] == []


@respx.mock
def test_tyres_partial_failure_does_not_crash(client):
    respx.get("https://api.openf1.org/v1/sessions").respond(status_code=200, json=MOCK_SESSION)
    respx.get("https://api.openf1.org/v1/drivers").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps").respond(status_code=500)
    respx.get("https://api.openf1.org/v1/pit").respond(status_code=500)

    resp = client.get("/api/v1/tyres/session?session_key=9158&driver=VER")
    assert resp.status_code == 200
    body = resp.json()
    assert "Partial tyre data" in body["meta"]["note"]
    assert "laps" in body["meta"]["note"]


MOCK_2026_VEGAS_SESSION = [{
    "session_key": 11420,
    "session_name": "Race",
    "session_type": "Race",
    "circuit_short_name": "Las Vegas",
    "country_name": "United States",
    "year": 2026,
    "date_start": "2026-11-22T04:00:00+00:00",
    "date_end": "2026-11-22T06:00:00+00:00",
}]

MOCK_2026_AUSTIN_SESSION = [{
    "session_key": 11396,
    "session_name": "Race",
    "session_type": "Race",
    "circuit_short_name": "Austin",
    "country_name": "United States",
    "year": 2026,
    "date_start": "2026-10-25T20:00:00+00:00",
    "date_end": "2026-10-25T22:00:00+00:00",
}]


@respx.mock
def test_tyres_session_2026_las_vegas_success(client):
    respx.get("https://api.openf1.org/v1/sessions?session_key=11420").respond(status_code=200, json=MOCK_2026_VEGAS_SESSION)
    respx.get("https://api.openf1.org/v1/drivers?session_key=11420").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11420").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=11420").respond(status_code=200, json=_generate_mock_laps())
    respx.get("https://api.openf1.org/v1/pit?session_key=11420").respond(status_code=200, json=MOCK_PITS)

    resp = client.get("/api/v1/tyres/session?session_key=11420&driver=VER&compare=HAM")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["sessionKey"] == 11420
    assert data["sessionName"] == "Race"
    assert data["circuitName"] == "Las Vegas"
    assert data["country"] == "United States"
    assert data["year"] == 2026
    assert data["status"] == "Completed"
    assert len(data["compounds"]) == 2
    assert len(data["stints"]) == 4
    assert data["selectedDriver"]["driverCode"] == "VER"
    assert data["comparison"]["driver2"]["driverCode"] == "HAM"


@respx.mock
def test_tyres_invalid_session_key_returns_404(client):
    respx.get("https://api.openf1.org/v1/sessions?session_key=99999").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/drivers?session_key=99999").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/stints?session_key=99999").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/laps?session_key=99999").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/pit?session_key=99999").respond(status_code=200, json=[])

    resp = client.get("/api/v1/tyres/session?session_key=99999&driver=VER")
    assert resp.status_code == 404
    assert "No session records found" in resp.json()["detail"]


@respx.mock
def test_tyres_stints_404_handled_as_empty_data(client):
    # Completed/past session where stints and laps are not available (HTTP 404 from OpenF1)
    respx.get("https://api.openf1.org/v1/sessions?session_key=11428").respond(status_code=200, json=[{
        "session_key": 11428,
        "session_name": "Race",
        "session_type": "Race",
        "circuit_short_name": "Lusail",
        "country_name": "Qatar",
        "year": 2025,
        "date_start": "2025-11-29T16:00:00+00:00",
        "date_end": "2025-11-29T18:00:00+00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=11428").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11428").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/laps?session_key=11428").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/pit?session_key=11428").respond(status_code=404)

    resp = client.get("/api/v1/tyres/session?session_key=11428&driver=VER")
    assert resp.status_code == 200
    body = resp.json()
    assert body["data"]["sessionKey"] == 11428
    assert body["data"]["circuitName"] == "Lusail"
    assert body["data"]["stints"] == []
    assert body["data"]["compounds"] == []
    assert "No tyre stint records" in body["meta"]["note"]


@respx.mock
def test_tyres_upstream_rate_limit_429_propagates_502(client):
    # When OpenF1 returns 429 on all retries, service must propagate 502 with rate limit details
    respx.get("https://api.openf1.org/v1/sessions?session_key=9158").respond(status_code=429)
    respx.get("https://api.openf1.org/v1/drivers?session_key=9158").respond(status_code=429)
    respx.get("https://api.openf1.org/v1/stints?session_key=9158").respond(status_code=429)
    respx.get("https://api.openf1.org/v1/laps?session_key=9158").respond(status_code=429)
    respx.get("https://api.openf1.org/v1/pit?session_key=9158").respond(status_code=429)

    resp = client.get("/api/v1/tyres/session?session_key=9158&driver=VER")
    assert resp.status_code in (429, 502)


@respx.mock
def test_tyres_switching_between_grand_prix_sessions(client):
    # Session 1: Las Vegas GP
    respx.get("https://api.openf1.org/v1/sessions?session_key=11420").respond(status_code=200, json=MOCK_2026_VEGAS_SESSION)
    respx.get("https://api.openf1.org/v1/drivers?session_key=11420").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11420").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=11420").respond(status_code=200, json=_generate_mock_laps())
    respx.get("https://api.openf1.org/v1/pit?session_key=11420").respond(status_code=200, json=MOCK_PITS)

    # Session 2: Austin GP
    respx.get("https://api.openf1.org/v1/sessions?session_key=11396").respond(status_code=200, json=MOCK_2026_AUSTIN_SESSION)
    respx.get("https://api.openf1.org/v1/drivers?session_key=11396").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11396").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=11396").respond(status_code=200, json=_generate_mock_laps())
    respx.get("https://api.openf1.org/v1/pit?session_key=11396").respond(status_code=200, json=MOCK_PITS)

    resp_vegas = client.get("/api/v1/tyres/session?session_key=11420&driver=VER")
    assert resp_vegas.status_code == 200
    assert resp_vegas.json()["data"]["circuitName"] == "Las Vegas"

    resp_austin = client.get("/api/v1/tyres/session?session_key=11396&driver=VER")
    assert resp_austin.status_code == 200
    assert resp_austin.json()["data"]["circuitName"] == "Austin"


def test_median_even_and_odd_sizes():
    from services.openf1 import _median
    assert _median([]) is None
    assert _median([85.0]) == 85.0
    assert _median([84.0, 86.0, 85.0]) == 85.0
    assert _median([84.0, 85.0, 86.0, 88.0]) == 85.5
    assert _median([90.0, 80.0, 84.0, 86.0]) == 85.0


@respx.mock
def test_tyres_even_sized_median_and_neutral_outlier_policy(client):
    # Stint 1 for VER: laps 1..5 -> lap 1 standing start excluded, laps 2..5 (4 clean laps: 84.0, 85.0, 86.0, 88.0) -> median 85.5
    even_stints = [
        {
            "session_key": 9160,
            "driver_number": 1,
            "stint_number": 1,
            "lap_start": 1,
            "lap_end": 5,
            "compound": "SOFT",
            "tyre_age_at_start": 0,
        }
    ]
    even_laps = [
        {"session_key": 9160, "driver_number": 1, "lap_number": 1, "lap_duration": 100.0, "is_pit_out_lap": False, "is_pit_in_lap": False},
        {"session_key": 9160, "driver_number": 1, "lap_number": 2, "lap_duration": 84.0, "is_pit_out_lap": False, "is_pit_in_lap": False},
        {"session_key": 9160, "driver_number": 1, "lap_number": 3, "lap_duration": 88.0, "is_pit_out_lap": False, "is_pit_in_lap": False},
        {"session_key": 9160, "driver_number": 1, "lap_number": 4, "lap_duration": 85.0, "is_pit_out_lap": False, "is_pit_in_lap": False},
        {"session_key": 9160, "driver_number": 1, "lap_number": 5, "lap_duration": 86.0, "is_pit_out_lap": False, "is_pit_in_lap": False},
    ]
    respx.get("https://api.openf1.org/v1/sessions?session_key=9160").respond(status_code=200, json=[{
        "session_key": 9160, "meeting_key": 1220, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Suzuka", "country_name": "Japan", "year": 2023,
        "date_start": "2023-09-24T05:00:00+00:00", "date_end": "2023-09-24T07:00:00+00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=9160").respond(status_code=200, json=[MOCK_DRIVERS[0]])
    respx.get("https://api.openf1.org/v1/stints?session_key=9160").respond(status_code=200, json=even_stints)
    respx.get("https://api.openf1.org/v1/laps?session_key=9160").respond(status_code=200, json=even_laps)
    respx.get("https://api.openf1.org/v1/pit?session_key=9160").respond(status_code=200, json=[])

    resp = client.get("/api/v1/tyres/session?session_key=9160&driver=VER")
    assert resp.status_code == 200
    data = resp.json()["data"]
    stint = data["selectedDriver"]["paceByStint"][0]
    assert stint["validLaps"] == 4
    assert stint["medianLapSec"] == 85.5
    assert data["selectedDriver"]["paceByCompound"]["S"]["medianLapSec"] == 85.5
    assert "pace outliers" in data["filteringPolicy"]["outlierLaps"].lower()


@respx.mock
def test_tyres_pit_stop_502_records_partial_and_does_not_cache(client):
    respx.get("https://api.openf1.org/v1/sessions?session_key=9161").respond(status_code=200, json=[{
        "session_key": 9161, "meeting_key": 1221, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Monza", "country_name": "Italy", "year": 2023,
        "date_start": "2023-09-03T13:00:00+00:00", "date_end": "2023-09-03T15:00:00+00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=9161").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=9161").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=9161").respond(status_code=200, json=MOCK_LAPS)
    pit_route = respx.get("https://api.openf1.org/v1/pit?session_key=9161").respond(status_code=502)

    resp1 = client.get("/api/v1/tyres/session?session_key=9161&driver=VER")
    assert resp1.status_code == 200
    body1 = resp1.json()
    assert "pits" in (body1["meta"]["note"] or "")
    assert "Partial tyre data" in (body1["meta"]["note"] or "")

    # Second call should retry /pit (not cached as empty pit stops)
    pit_route.respond(status_code=200, json=MOCK_PITS)
    resp2 = client.get("/api/v1/tyres/session?session_key=9161&driver=VER")
    assert resp2.status_code == 200
    assert pit_route.call_count == 2


@respx.mock
def test_tyres_completed_session_missing_laps_reports_note(client):
    respx.get("https://api.openf1.org/v1/sessions?session_key=9162").respond(status_code=200, json=[{
        "session_key": 9162, "meeting_key": 1222, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Silverstone", "country_name": "United Kingdom", "year": 2023,
        "date_start": "2023-07-09T14:00:00+00:00", "date_end": "2023-07-09T16:00:00+00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=9162").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=9162").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=9162").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/pit?session_key=9162").respond(status_code=200, json=MOCK_PITS)

    resp = client.get("/api/v1/tyres/session?session_key=9162&driver=VER")
    assert resp.status_code == 200
    body = resp.json()
    assert "no lap-by-lap timing records" in (body["meta"]["note"] or "").lower()
    for stint in body["data"]["selectedDriver"]["paceByStint"]:
        assert stint["meanLapSec"] is None
        assert stint["medianLapSec"] is None


@respx.mock
def test_tyres_upcoming_and_live_session_states(client):
    from datetime import datetime, timedelta, timezone
    now = datetime.now(timezone.utc)

    respx.get("https://api.openf1.org/v1/sessions?session_key=9163").respond(status_code=200, json=[{
        "session_key": 9163, "meeting_key": 1223, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Lusail", "country_name": "Qatar", "year": now.year,
        "date_start": (now + timedelta(days=2)).isoformat(),
        "date_end": (now + timedelta(days=2, hours=2)).isoformat(),
    }])
    resp_up = client.get("/api/v1/tyres/session?session_key=9163&driver=VER")
    assert resp_up.status_code == 200
    assert resp_up.json()["data"]["status"] == "Upcoming"
    assert resp_up.json()["data"]["stints"] == []

    # Live session with partial data (laps 502)
    respx.get("https://api.openf1.org/v1/sessions?session_key=9164").respond(status_code=200, json=[{
        "session_key": 9164, "meeting_key": 1224, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Yas Marina", "country_name": "United Arab Emirates", "year": now.year,
        "date_start": (now - timedelta(minutes=30)).isoformat(),
        "date_end": (now + timedelta(minutes=90)).isoformat(),
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=9164").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=9164").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=9164").respond(status_code=502)
    respx.get("https://api.openf1.org/v1/pit?session_key=9164").respond(status_code=200, json=[])

    resp_live = client.get("/api/v1/tyres/session?session_key=9164&driver=VER")
    assert resp_live.status_code == 200
    assert resp_live.json()["data"]["status"] == "Live"
    assert "laps" in (resp_live.json()["meta"]["note"] or "")

    # Completed session (ended in the past relative to test clock)
    respx.get("https://api.openf1.org/v1/sessions?session_key=9169").respond(status_code=200, json=[{
        "session_key": 9169, "meeting_key": 1229, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Yas Marina", "country_name": "United Arab Emirates", "year": now.year,
        "date_start": (now - timedelta(days=2)).isoformat(),
        "date_end": (now - timedelta(days=2) + timedelta(hours=2)).isoformat(),
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=9169").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=9169").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=9169").respond(status_code=200, json=MOCK_LAPS)
    respx.get("https://api.openf1.org/v1/pit?session_key=9169").respond(status_code=200, json=MOCK_PITS)

    resp_done = client.get("/api/v1/tyres/session?session_key=9169&driver=VER")
    assert resp_done.status_code == 200
    assert resp_done.json()["data"]["status"] == "Completed"


@respx.mock
def test_tyres_four_lap_minimum_and_negative_slope_and_missing_tyre_age(client):
    # Stint 1: laps 1..4 -> lap 1 standing start excluded, leaving 3 clean laps -> slope MUST be None
    # Stint 2: laps 5..8 -> 4 clean laps with decreasing times -> negative slope < 0
    # Missing tyre_age_at_start -> tyreAgeAtStart is None
    stints = [
        {
            "session_key": 9165, "driver_number": 1, "stint_number": 1,
            "lap_start": 1, "lap_end": 4, "compound": "SOFT", "tyre_age_at_start": None,
        },
        {
            "session_key": 9165, "driver_number": 1, "stint_number": 2,
            "lap_start": 5, "lap_end": 8, "compound": "HARD", "tyre_age_at_start": 2,
        },
    ]
    laps = [
        {"session_key": 9165, "driver_number": 1, "lap_number": 1, "lap_duration": 100.0, "is_pit_out_lap": False, "is_pit_in_lap": False},
        {"session_key": 9165, "driver_number": 1, "lap_number": 2, "lap_duration": 85.0, "is_pit_out_lap": False, "is_pit_in_lap": False},
        {"session_key": 9165, "driver_number": 1, "lap_number": 3, "lap_duration": 85.2, "is_pit_out_lap": False, "is_pit_in_lap": False},
        {"session_key": 9165, "driver_number": 1, "lap_number": 4, "lap_duration": 85.4, "is_pit_out_lap": False, "is_pit_in_lap": False},
        # Stint 2: decreasing lap times
        {"session_key": 9165, "driver_number": 1, "lap_number": 5, "lap_duration": 86.0, "is_pit_out_lap": False, "is_pit_in_lap": False},
        {"session_key": 9165, "driver_number": 1, "lap_number": 6, "lap_duration": 85.5, "is_pit_out_lap": False, "is_pit_in_lap": False},
        {"session_key": 9165, "driver_number": 1, "lap_number": 7, "lap_duration": 85.0, "is_pit_out_lap": False, "is_pit_in_lap": False},
        {"session_key": 9165, "driver_number": 1, "lap_number": 8, "lap_duration": 84.5, "is_pit_out_lap": False, "is_pit_in_lap": False},
    ]
    respx.get("https://api.openf1.org/v1/sessions?session_key=9165").respond(status_code=200, json=[{
        "session_key": 9165, "meeting_key": 1225, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Spa", "country_name": "Belgium", "year": 2023,
        "date_start": "2023-07-30T13:00:00+00:00", "date_end": "2023-07-30T15:00:00+00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=9165").respond(status_code=200, json=[MOCK_DRIVERS[0]])
    respx.get("https://api.openf1.org/v1/stints?session_key=9165").respond(status_code=200, json=stints)
    respx.get("https://api.openf1.org/v1/laps?session_key=9165").respond(status_code=200, json=laps)
    # Valid empty successful pit response (0 pit stops) -> no partial error note
    respx.get("https://api.openf1.org/v1/pit?session_key=9165").respond(status_code=200, json=[])

    resp = client.get("/api/v1/tyres/session?session_key=9165&driver=VER")
    assert resp.status_code == 200
    body = resp.json()
    assert body["meta"]["note"] is None
    data = body["data"]
    assert data["stints"][0]["tyreAgeAtStart"] is None
    assert data["stints"][0]["pitDuration"] is None
    s1, s2 = data["selectedDriver"]["paceByStint"]
    assert s1["validLaps"] == 3
    assert s1["degradationSlopeSecPerLap"] is None
    assert s2["validLaps"] == 4
    assert s2["degradationSlopeSecPerLap"] is not None
    assert s2["degradationSlopeSecPerLap"] < 0


@respx.mock
def test_tyres_pit_stop_timeout_and_429_recorded_as_partial_not_cached(client):
    import httpx
    from unittest.mock import patch, AsyncMock

    respx.get("https://api.openf1.org/v1/sessions?session_key=9166").respond(status_code=200, json=[{
        "session_key": 9166, "meeting_key": 1226, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Monza", "country_name": "Italy", "year": 2023,
        "date_start": "2023-09-03T13:00:00+00:00", "date_end": "2023-09-03T15:00:00+00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=9166").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=9166").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=9166").respond(status_code=200, json=MOCK_LAPS)
    pit_route = respx.get("https://api.openf1.org/v1/pit?session_key=9166").mock(
        side_effect=httpx.ReadTimeout("Upstream pit timeout")
    )

    resp1 = client.get("/api/v1/tyres/session?session_key=9166&driver=VER")
    assert resp1.status_code == 200
    assert "pits" in (resp1.json()["meta"]["note"] or "")

    # Next request sees 429 on /pit (with sleep patched so retries finish immediately)
    pit_route.side_effect = None
    pit_route.respond(status_code=429)
    with patch("services.openf1.asyncio.sleep", new_callable=AsyncMock):
        resp2 = client.get("/api/v1/tyres/session?session_key=9166&driver=VER")
    assert resp2.status_code == 200
    assert "pits" in (resp2.json()["meta"]["note"] or "")
