# F1 PULSE — Backend REST API

Centralized Formula 1 analytics and live timing REST API for **F1 PULSE**.

Built with **Python 3.12+**, **FastAPI**, **Uvicorn**, and **HTTPX**.

---

## 1. Architecture Overview

The backend acts as an aggregating and normalizing gateway between external motorsport APIs and the F1 PULSE frontend:

- **Jolpica F1 API** (`https://api.jolpi.ca/ergast/f1/`): Official ergonomic Ergast mirror for season calendars, driver/constructor standings, and driver race histories.
- **OpenF1 API** (`https://api.openf1.org/v1/`): High-resolution telemetry, timing intervals, lap durations, tyre stints, and race control flag events.
- **Open-Meteo** (`https://api.open-meteo.com/v1/forecast`): Circuit trackside weather and forecasts.

### Standard Response Envelope

All API endpoints return data wrapped in the uniform envelope:

```json
{
  "data": { ... },
  "meta": {
    "source": "backend",
    "fetchedAt": "2026-11-25T12:00:00Z",
    "note": null
  }
}
```

---

## 2. Directory Layout

```
backend/
├── main.py              # FastAPI application entry point & CORS configuration
├── config.py            # Environment-driven settings (pydantic/dotenv)
├── cache.py             # Asyncio-safe TTL memory cache
├── requirements.txt     # Python dependencies
├── .env.example         # Environment template
├── models/
│   ├── __init__.py
│   └── schemas.py       # Pydantic data models & envelopes
├── services/
│   ├── __init__.py
│   ├── jolpica.py       # Jolpica F1 client & normalizer
│   ├── openf1.py        # OpenF1 timing & stint aggregation
│   └── open_meteo.py    # Weather forecasts & WMO mappings
├── routers/
│   ├── __init__.py
│   ├── health.py        # Provider connectivity & health checks
│   ├── seasons.py       # Season overview statistics
│   ├── standings.py     # Drivers & Constructors standings
│   ├── calendar.py      # Race schedule & Next Grand Prix
│   ├── drivers.py       # Driver race lap data & career finishes
│   ├── timing.py        # Live timing tower & sessions archive
│   └── weather.py       # Trackside weather data
└── tests/
    ├── __init__.py
    ├── conftest.py      # Test fixtures & respx HTTP mocks
    └── test_*.py        # Test suites for all routers
```

---

## 3. Quick Start

### Prerequisites
- Python 3.10+ (Python 3.12 recommended)
- `pip`

### Step 1: Install Dependencies
```bash
cd backend
python -m venv venv
# On Windows:
.\venv\Scripts\activate
# On macOS / Linux:
source venv/bin/activate

pip install -r requirements.txt
```

### Step 2: Environment Configuration
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

Default `.env` settings:
```ini
APP_ENV=development
BACKEND_HOST=0.0.0.0
BACKEND_PORT=8000
FRONTEND_ORIGINS=http://localhost:8090,http://127.0.0.1:8090
OPENF1_BASE_URL=https://api.openf1.org/v1
JOLPICA_BASE_URL=https://api.jolpi.ca/ergast/f1
OPEN_METEO_BASE_URL=https://api.open-meteo.com/v1/forecast
```

### Step 3: Start the Backend Server
```bash
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```
Interactive API documentation will be available at:
- Swagger UI: `http://localhost:8000/docs`
- ReDoc: `http://localhost:8000/redoc`

### Step 4: Run the Frontend (in another terminal)
```bash
cd frontend
python -m http.server 8090
```
Access F1 PULSE at `http://localhost:8090`.

---

## 4. Running Tests

Tests use `pytest` and `respx` to mock external API requests (zero dependency on external network during testing):

```bash
cd backend
pytest -v
```

---

## 5. API Reference Summary

| Endpoint | Method | Description |
|---|---|---|
| `/api/v1/health` | GET | Status of API and external providers |
| `/api/v1/seasons/{season}/summary` | GET | Season stats (races completed, driver count) |
| `/api/v1/standings/drivers?season=YEAR` | GET | Drivers Championship standings |
| `/api/v1/standings/constructors?season=YEAR` | GET | Constructors Championship standings |
| `/api/v1/calendar?season=YEAR` | GET | Full Grand Prix calendar |
| `/api/v1/races/next?season=YEAR` | GET | Next upcoming race & session schedule |
| `/api/v1/drivers/{code}/race?season=YEAR` | GET | Lap pace, stint breakdown, consistency |
| `/api/v1/drivers/{code}/results?season=YEAR` | GET | Race-by-race finishes and points |
| `/api/v1/timing/sessions?year=YEAR` | GET | Available timing sessions |
| `/api/v1/timing/feed?session=KEY` | GET | Live timing tower, sector bests, race control |
| `/api/v1/weather?latitude=LAT&longitude=LON` | GET | Trackside weather conditions & forecast |
