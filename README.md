<div align="center">

# F1 PULSE

**EVERY LAP. EVERY SECOND. EVERY STRATEGY.**

A Formula 1 analytics and live-timing platform combining a FastAPI backend that aggregates, rate-limits, caches, and normalizes three public motorsport APIs with a dependency-light vanilla JavaScript dashboard.

[![Backend Tests](https://github.com/ashutoshkumar123-QN/F1-PULSE/actions/workflows/backend-tests.yml/badge.svg)](https://github.com/ashutoshkumar123-QN/F1-PULSE/actions/workflows/backend-tests.yml)
![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES_Modules-F7DF1E?logo=javascript&logoColor=black)
![HTML5](https://img.shields.io/badge/HTML5-E34F26?logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/CSS3-1572B6?logo=css3&logoColor=white)
![Chart.js](https://img.shields.io/badge/Chart.js-FF6384?logo=chartdotjs&logoColor=white)
![Pytest](https://img.shields.io/badge/tested_with-pytest-0A9EDC?logo=pytest&logoColor=white)

[Repository](https://github.com/ashutoshkumar123-QN/F1-PULSE) · [Features](#features) · [Architecture](#system-architecture) · [Setup](#installation-and-setup) · [API](#api-reference) · [Testing](#testing) · [Roadmap](#roadmap)

</div>

---

## Overview

Formula 1 telemetry and championship data live across fragmented public sources: season standings and race schedules in one API, session timing, laps, and tyre stints in another, and circuit weather in a third—each with distinct schemas and rate limits.

**F1 PULSE** unifies these behind a single REST API and a multi-page motorsport dashboard:

- **Backend (`backend/`)**: Built with **FastAPI**, **HTTPX**, and **Pydantic**. Fetches data from [OpenF1](https://openf1.org), [Jolpica F1](https://github.com/jolpica/jolpica-f1), and [Open-Meteo](https://open-meteo.com), enforces OpenF1 rate limits with single-flight request deduplication (`services/limiter.py`), caches responses with per-endpoint TTLs (`cache.py`), and returns a uniform `{ data, meta }` envelope.
- **Frontend (`frontend/`)**: Build-free **HTML5**, **CSS3**, **Vanilla JS ES modules**, **Chart.js**, and **Lucide Icons**. Every panel tags its data provenance (`backend`, `openf1`, `jolpica`, `open-meteo`, `sample`, `estimate`, or `simulation`) so modelled or synthetic figures are never presented as official recorded data.

## Features

Statuses reflect the current codebase:

| Module | Status | Implementation Summary |
|---|---|---|
| **Overview Dashboard** | Implemented | Editorial landing page (`index.html`) with featured highlights, season KPIs, top-3 title contenders, top-10 driver/constructor boards, next Grand Prix card, race intelligence panels, and head-to-head driver spotlight. |
| **Drivers' Championship** | Implemented | Dedicated `pages/championship.html` with season selector, KPI summary, podium battle cards, searchable/sortable standings table with nationality flags, and Chart.js points distribution. |
| **Constructors' Championship** | Implemented | Constructors tab on `pages/championship.html` backed by `/api/v1/standings/constructors`. |
| **Driver Analytics** | Implemented | Multi-driver comparison (up to 3 drivers), normalized attribute radar, season finishing trend, clean lap pace trace, and sector/consistency metrics (`pages/drivers.html`). |
| **Live Timing** | Implemented | Broadcast timing tower (`pages/timing.html`) with sectors (purple/green/yellow), gaps, intervals, tyre compound/age, session bests, FIA race control feed, and lap history. Polls every 8s when a session is live; archived sessions load once. |
| **Race Calendar** | Implemented | Dedicated `pages/calendar.html` with 3-column Grand Prix grid, season selector, round status filters, `.ics` calendar export, and contextual links that pre-select the clicked Grand Prix in Weather, Tyres, and Strategy. |
| **Weather Analytics** | Implemented | Dedicated `pages/weather.html` distinguishing historical race-day archive weather from current forecasts via Open-Meteo, with optional OpenF1 track temperature enrichment and hourly charts/logs. |
| **Tyre Analytics** | Implemented | Dedicated `pages/tyres.html` backed by OpenF1 (`/api/v1/tyres/session`) for compound overviews, stint timelines, clean lap pace progression, OLS degradation slopes, and driver comparisons. Overview still displays clearly labelled model estimates. |
| **Race Strategy** | Implemented | Dedicated `pages/strategy.html` combining actual reconstructed pit-stop strategies (`/api/v1/strategy/session`) with an interactive Strategy Simulator (`POST /api/v1/strategy/simulate`, clearly labelled `SIMULATED STRATEGY — NOT OFFICIAL RACE DATA`). |

### Data Modes

Switched via **Settings → "Use live public APIs"** (persisted in `localStorage`):
- **Live** (default): Queries the FastAPI backend (`http://127.0.0.1:8000/api/v1`). Standings, calendar, and weather can fall back to public APIs directly if the backend is offline; timing, tyres, and strategy telemetry require the backend.
- **Sample**: Uses synthetic data from `frontend/js/data/mockData.js`, explicitly tagged as `Sample data`.

## Screenshots

> Authentic application screenshots have not been committed yet. Capture instructions and the full 9-page checklist are in [`docs/screenshots/README.md`](docs/screenshots/README.md).

## System Architecture

```mermaid
flowchart TD
    OF1[OpenF1 API]
    JOL[Jolpica F1 API]
    OM[Open-Meteo API]

    subgraph BE[FastAPI Backend — /api/v1]
        direction TB
        RT[Routers<br/>health, seasons, standings, calendar,<br/>drivers, timing, weather, tyres, strategy]
        SV[Provider Services<br/>openf1, jolpica, open_meteo, strategy]
        RL[Rate Limiter & Single-Flight<br/>services/limiter.py]
        NM[Data Normalization<br/>Pydantic Schemas]
        CA[(In-Memory TTL Cache<br/>cache.py)]
        RT --> SV --> NM
        SV <--> RL
        SV <--> CA
    end

    OF1 <--> RL
    JOL <--> SV
    OM <--> SV

    NM --> API[REST API<br/>data + meta envelope]
    API --> FE[Frontend API Layer<br/>frontend/js/api.js]
    FE --> MOD[Dashboard Pages & Contextual Routing]
    MOD --> CH[Chart.js Visualizations & Timing Tables]
```

More architectural details and sequence diagrams are in [`docs/architecture/system-architecture.md`](docs/architecture/system-architecture.md) and [`docs/architecture/data-flow.md`](docs/architecture/data-flow.md).

## Technology Stack

| Layer | Technology | Usage |
|---|---|---|
| **Backend** | Python 3.12+ | Core runtime (CI tests on Python 3.12) |
| | FastAPI & Uvicorn | REST API framework, OpenAPI/Swagger docs, ASGI server |
| | HTTPX | Async HTTP client for upstream provider requests |
| | Pydantic | Request/response validation (`ApiResponse`, `MetaBlock`, `StrategySimulateRequest`) |
| | python-dotenv | Loads `.env` configuration in `backend/config.py` |
| **Frontend** | HTML5 & CSS3 | Multi-page editorial UI and responsive design tokens |
| | Vanilla JS (ES Modules) | Modular page controllers, contextual URL routing, polling |
| | Chart.js 4 & Lucide Icons | Vendored locally under `frontend/assets/vendor/` |
| **Data** | OpenF1, Jolpica F1, Open-Meteo | Live/archived telemetry, standings/calendar, and weather |
| **Testing** | Pytest, pytest-asyncio, respx | Mocked backend test suite (`98` tests) |
| | Node.js `node:test` | Frontend regression suite (`23` tests) |

## Project Structure

```text
F1-PULSE/
├── .github/workflows/
│   └── backend-tests.yml          # GitHub Actions CI for backend pytest suite
├── backend/
│   ├── main.py                    # FastAPI app, CORS, exception handler, routers
│   ├── config.py                  # Env settings, cache TTLs, rate-limit config
│   ├── cache.py                   # Async in-memory TTL cache
│   ├── pytest.ini
│   ├── requirements.txt
│   ├── .env.example
│   ├── models/schemas.py          # Pydantic schemas & response envelopes
│   ├── routers/                   # calendar, drivers, health, seasons, standings,
│   │                              # strategy, timing, tyres, weather
│   ├── services/                  # jolpica, openf1, open_meteo, limiter, strategy
│   └── tests/                     # 9 pytest test modules + conftest.py
├── frontend/
│   ├── index.html                 # Overview page
│   ├── pages/                     # calendar, championship, drivers, strategy,
│   │                              # timing, tyres, weather
│   ├── css/                       # variables, global, layout, components,
│   │                              # dashboard, responsive
│   ├── js/
│   │   ├── app.js, api.js, config.js, navigation.js, utils.js
│   │   ├── components/            # charts, footer, header, leaderboard, search,
│   │   │                          # settings, sidebar, stub
│   │   ├── data/                  # mockData.js, model.js, sessionMatch.js
│   │   └── pages/                 # calendar, championship, drivers, overview,
│   │                              # strategy, timing, tyres, weather
│   ├── assets/                    # vendored Chart.js, Lucide, hero.jpg
│   └── tests/regression.test.mjs  # Frontend unit & regression tests
├── docs/
│   ├── architecture/              # system-architecture.md, data-flow.md
│   ├── screenshots/README.md      # Screenshot capture checklist
│   ├── project-documentation.md
│   └── repository-metadata.md
├── Start F1 PULSE.bat             # Windows double-click launcher
├── Start F1 PULSE.ps1             # Windows PowerShell launcher (venv + servers)
├── .env.example
├── .gitignore
└── README.md
```

## Installation and Setup

**Prerequisites:** Git, Python 3.12+, Windows PowerShell. (Optional: Node.js for running `frontend/tests/regression.test.mjs`.)

### Quick Start (Windows)

Double-click **`Start F1 PULSE.bat`** or run **`Start F1 PULSE.ps1`**. The launcher checks Python, creates `backend/venv` and installs `backend/requirements.txt` if missing, copies `backend/.env.example` to `backend/.env` if absent, starts FastAPI on `127.0.0.1:8000` and the frontend on `127.0.0.1:5501`, and opens the browser.

### Manual Setup (Windows PowerShell)

1. **Clone the repository**
   ```powershell
   git clone https://github.com/ashutoshkumar123-QN/F1-PULSE.git
   cd F1-PULSE
   ```

2. **Create and activate a virtual environment**
   ```powershell
   cd backend
   python -m venv venv
   .\venv\Scripts\Activate.ps1
   ```

3. **Install backend dependencies**
   ```powershell
   pip install -r requirements.txt
   ```

4. **Create local `.env`** (inside `backend/`)
   ```powershell
   Copy-Item .env.example .env
   ```
   Key environment variables in `backend/config.py`:
   - `APP_ENV` (`development`), `BACKEND_HOST` (`0.0.0.0`), `BACKEND_PORT` (`8000`)
   - `FRONTEND_ORIGINS` (default includes `localhost`/`127.0.0.1` on ports `8090`, `5500`, `5501`, `3000`, `8000`)
   - `OPENF1_BASE_URL`, `JOLPICA_BASE_URL`, `OPEN_METEO_BASE_URL`, `OPEN_METEO_ARCHIVE_URL`
   - `HTTP_TIMEOUT` (`15.0`), `OPENF1_RATE_LIMIT_PER_SECOND` (`3`), `OPENF1_RATE_LIMIT_PER_MINUTE` (`30`), `TYRE_OUTLIER_THRESHOLD_RATIO` (`1.12`)

5. **Start FastAPI** (from `backend/`)
   ```powershell
   uvicorn main:app --reload --host 127.0.0.1 --port 8000
   ```

6. **Open Swagger UI**
   - Swagger: <http://127.0.0.1:8000/docs>
   - ReDoc: <http://127.0.0.1:8000/redoc>

7. **Start the frontend** (in a second PowerShell window, from `frontend/`)
   ```powershell
   python -m http.server 5501 --bind 127.0.0.1
   ```
   *(Port `8090` is also in the default `FRONTEND_ORIGINS` CORS allow-list.)*

8. **Open in browser**: <http://127.0.0.1:5501/index.html>

## API Reference

Base path: `/api/v1`. CORS allows `GET`, `POST`, and `OPTIONS`. Responses return `{ "data": ..., "meta": { "source", "fetchedAt", "note" } }`.

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/` | Root API status and documentation links |
| `GET` | `/api/v1/health` | API status and upstream provider reachability/latency |
| `GET` | `/api/v1/seasons/{season}/summary` | Completed/total rounds, driver and constructor counts |
| `GET` | `/api/v1/standings/drivers?season=` | Drivers' Championship standings |
| `GET` | `/api/v1/standings/constructors?season=` | Constructors' Championship standings |
| `GET` | `/api/v1/calendar?season=` | Full season schedule with round status |
| `GET` | `/api/v1/races/next?season=` | Next Grand Prix details and session schedule |
| `GET` | `/api/v1/drivers/{code}/results?season=` | Race-by-race grid, finish, points, and status |
| `GET` | `/api/v1/drivers/{code}/race?season=&session=` | OpenF1 lap pace, sector splits, stints, and consistency |
| `GET` | `/api/v1/timing/sessions?year=` | OpenF1 sessions for a year with computed status |
| `GET` | `/api/v1/timing/feed?session=` | Timing tower, sector bests, and race control feed |
| `GET` | `/api/v1/weather?latitude=&longitude=&date=&session_key=` | Open-Meteo forecast/archive + optional OpenF1 track temp |
| `GET` | `/api/v1/tyres/session?session_key=&driver=&compare=` | OpenF1 stint timeline, pace, degradation, and comparison |
| `GET` | `/api/v1/strategy/session?session_key=&season=&round=` | Reconstructed race pit-stop strategies and insights |
| `POST` | `/api/v1/strategy/simulate` | Interactive multi-strategy simulation (labelled simulated) |

**Rate Limiting:** `services/limiter.py` enforces OpenF1 free-tier limits (3 req/s, 30 req/min), coalesces concurrent identical requests (single-flight), and retries HTTP 429 responses using `Retry-After` or exponential backoff.

## Testing

### Backend (Pytest)

Run from `backend/` with the virtual environment active (all provider calls are mocked with `respx`—no network access required):

```powershell
python -m pytest -v
```

Latest verified run: **98 passed** across `test_calendar.py`, `test_drivers.py`, `test_health.py`, `test_rate_limiting.py`, `test_standings.py`, `test_strategy.py`, `test_timing.py`, and `test_tyres.py` / `test_weather.py`.

### Frontend (Node.js)

Run from the repository root:

```powershell
node --test frontend/tests/regression.test.mjs
```

Latest verified run: **23 passed**.

## Roadmap

Planned future improvements (not yet implemented):
- [ ] Matplotlib-based analytical visualizations alongside Chart.js
- [ ] Offline support and enhanced network resilience in the frontend
- [ ] Expanded race strategy analytics (safety car / VSC probability modelling)
- [ ] Production deployment templates and observability/monitoring

## Development Workflow

F1 PULSE uses a **`feature/* → develop → main`** branching strategy (full guide in [`docs/git-workflow.md`](docs/git-workflow.md)):

- **`main`**: Stable production and submission branch.
- **`develop`**: Integration branch where completed features are combined and tested.
- **Feature branches** (branched from `develop`):
  - `feature/frontend-ui`
  - `feature/backend-analytics`
  - `feature/offline-network-resilience`
  - `feature/matplotlib-analytics`
  - `feature/race-context-navigation`
- **Pull Requests & Merge Strategy**: Features are developed on their respective `feature/*` branch, tested, and merged into `develop` via Pull Request. Only validated integration states on `develop` are merged into `main`.

## Author

**Ashutosh Kumar**  
B.Tech Computer Science and Engineering  
Lovely Professional University  
GitHub: [@ashutoshkumar123-QN](https://github.com/ashutoshkumar123-QN)

## References

- [FastAPI](https://fastapi.tiangolo.com/) · [Uvicorn](https://www.uvicorn.org/) · [HTTPX](https://www.python-httpx.org/) · [Pydantic](https://docs.pydantic.dev/) · [pytest](https://docs.pytest.org/) · [respx](https://lundberg.github.io/respx/)
- [Python](https://www.python.org/) · [Chart.js](https://www.chartjs.org/docs/latest/) · [Lucide Icons](https://lucide.dev/)
- Data Providers: [OpenF1 API](https://openf1.org/) · [Jolpica F1 API](https://github.com/jolpica/jolpica-f1) · [Open-Meteo API](https://open-meteo.com/en/docs)

---

<sub>F1 PULSE is an independent student project and is not affiliated with, endorsed by, or associated with Formula 1, the FIA, or any team.</sub>
