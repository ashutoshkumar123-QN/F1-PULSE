# System Architecture

F1 PULSE has two parts that communicate over HTTP: a stateless FastAPI backend and a static JavaScript frontend. This page describes what the code does today.

## Components

```mermaid
flowchart LR
    subgraph Providers
        OF1[OpenF1<br/>sessions, laps, stints,<br/>intervals, race control]
        JOL[Jolpica F1<br/>standings, schedule, results]
        OM[Open-Meteo<br/>hourly forecast]
    end

    subgraph Backend[FastAPI backend - backend/]
        MAIN[main.py<br/>CORS, error handler,<br/>router registration]
        ROUT[routers/<br/>health, seasons, standings,<br/>calendar, drivers, timing, weather]
        SERV[services/<br/>openf1, jolpica, open_meteo]
        SCH[models/schemas.py<br/>Pydantic models + ApiResponse]
        CACHE[(cache.py<br/>TTLCache)]
        CFG[config.py<br/>env settings + TTLs]
        MAIN --> ROUT --> SERV
        SERV --> SCH
        SERV <--> CACHE
        CFG -.-> SERV
    end

    subgraph Frontend[Static frontend - frontend/]
        API[js/api.js<br/>single data layer]
        PAGES[js/pages/*<br/>overview, championship,<br/>drivers, timing]
        CHART[Chart.js]
        MODEL[js/data/model.js<br/>strategy estimates]
        MOCK[js/data/mockData.js<br/>sample data]
        PAGES --> API
        API --> MOCK
        PAGES --> MODEL
        PAGES --> CHART
    end

    OF1 --> SERV
    JOL --> SERV
    OM --> SERV
    ROUT -- "/api/v1 JSON" --> API
```

## Backend layers

| Layer | Files | Responsibility |
|---|---|---|
| Application | `main.py` | Creates the app, enables CORS for `GET`/`OPTIONS` from `FRONTEND_ORIGINS`, installs a global exception handler (details shown only when `APP_ENV=development`), mounts routers under `/api/v1`. |
| Routers | `routers/*.py` | Validate inputs (for example the year range on `/seasons/{season}/summary`, numeric `session` on `/timing/feed`) and wrap results in `ApiResponse`. |
| Services | `services/*.py` | Call providers with HTTPX, map provider JSON into the app's models, derive values (session status, consistency, sector bests), and read/write the cache. Provider failures are turned into `HTTPException` (404, 502 or 504). |
| Schemas | `models/schemas.py` | Typed response models and the `{data, meta}` envelope. |
| Cache | `cache.py` | In-process dictionary protected by an `asyncio.Lock`. Entries expire by TTL. It is not shared between processes and is lost on restart. |
| Config | `config.py` | Reads environment variables and defines cache TTLs. |

### Cache lifetimes (from `config.py`)

| Setting | Seconds | Used for |
|---|---|---|
| `ttl_standings` | 900 | Driver and constructor standings |
| `ttl_calendar` | 3600 | Calendar, next race, season summary |
| `ttl_results` | 3600 | Driver season results; driver lap data (`/drivers/{code}/race`) for sessions that are not live |
| `ttl_sessions` | 1800 | OpenF1 session list |
| `ttl_timing_live` | 8 | Timing feed (all sessions); driver lap data for live sessions |
| `ttl_weather` | 600 | Weather forecasts |

## Frontend layers

- **Pages** (`frontend/pages/*.html` plus `frontend/js/pages/*.js`) render UI and never fetch directly. They call functions from `api.js`.
- **`api.js`** decides where data comes from, based on the saved mode (live or sample). In live mode it tries the backend first; for some endpoints it can then call a provider directly. Every response carries `meta.source` so the UI can label it.
- **`model.js`** holds pure functions that estimate lap times, pit windows and strategy outcomes. These are modelled values, not recorded data, and the UI labels them `estimate`.
- **Pages that are placeholders:** Weather, Tyres and Strategy render a "not built yet" stub (`components/stub.js`). Their content currently exists only as panels on the Overview page.

## Deployment shape

There is no deployment configuration in the repository. Locally, the backend runs under Uvicorn on port 8000 and the frontend is served by any static HTTP server (the docs use `python -m http.server 8090`).
