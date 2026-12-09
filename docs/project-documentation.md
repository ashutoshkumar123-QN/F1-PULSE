# F1 PULSE: Project Documentation

This is the technical companion to the root [README](../README.md). It records how the project is built and what each part does today, without repeating the setup steps.

See also: [System architecture](architecture/system-architecture.md) · [Data flow](architecture/data-flow.md) · [Screenshot checklist](screenshots/README.md) · [Repository metadata](repository-metadata.md)

## 1. Response envelope

All `/api/v1` routes return:

```json
{
  "data": { },
  "meta": { "source": "backend", "fetchedAt": "2026-01-01T12:00:00+00:00", "note": null }
}
```

`meta.note` carries caveats, for example a partial OpenF1 failure or "Track temperature is not provided by Open-Meteo."

## 2. Endpoint details

| Endpoint | Parameters | Provider | Notes |
|---|---|---|---|
| `GET /api/v1/health` | none | all three | Reports `ok` or `degraded` plus per-provider reachability and latency. |
| `GET /api/v1/seasons/{season}/summary` | `season` int, 1950 to 2100 | Jolpica | Counts of races, completed races, drivers, constructors. |
| `GET /api/v1/standings/drivers` | `season` (default `current`) | Jolpica | Position, code, name, team, points, wins. |
| `GET /api/v1/standings/constructors` | `season` | Jolpica | Position, name, colour, points, wins. |
| `GET /api/v1/calendar` | `season` | Jolpica | Each round marked `completed`, `next` or `upcoming`. |
| `GET /api/v1/races/next` | `season` | Jolpica | Circuit, coordinates, session start times. |
| `GET /api/v1/drivers/{code}/results` | `season` | Jolpica | Grid, finish, points, status, fastest-lap data per round. |
| `GET /api/v1/drivers/{code}/race` | `season`, optional `session` (OpenF1 session key) | OpenF1 | Without `session`, picks the latest Race session for the year. `400` for an invalid season, `404` if no sessions, `502` if OpenF1 fails. |
| `GET /api/v1/timing/sessions` | `year` int, 2020 to 2030 (default 2026) | OpenF1 | Sorted newest first; status is `Live` or `Completed`, computed from start and end times. |
| `GET /api/v1/timing/feed` | `session` (numeric key, required) | OpenF1 | `400` if not numeric. Partial data is returned with a note if some OpenF1 calls fail. |
| `GET /api/v1/weather` | `latitude` (-90 to 90), `longitude` (-180 to 180) | Open-Meteo | Returns `{ now, forecast }`. `trackTemp` is always `null`. |

Provider failures surface as HTTP 404, 502 or 504. Unhandled exceptions return a JSON 500 body; the `detail` field contains the exception text only when `APP_ENV=development`.

## 3. Driver consistency metric

`DriverRaceData.consistency` is the coefficient of variation of lap times over clean laps, `(standard deviation / mean) x 100`. A lower percentage means more consistent pace (documented in `models/schemas.py`).

## 4. Frontend modules

| Module | Role |
|---|---|
| `js/app.js` | Bootstraps each page: header, sidebar, footer, page module. |
| `js/api.js` | The only data layer. Live/sample mode, backend-first requests, request de-duplication, direct provider fallbacks for some endpoints. |
| `js/config.js` | Backend URL (`http://127.0.0.1:8000/api/v1`), provider URLs, request timeout (8 s). |
| `js/navigation.js` | Page registry, sidebar, mobile drawer, page transitions. |
| `js/pages/overview.js` | Season snapshot, title race, next GP, tyre / weather / pace / strategy panels, driver comparison. |
| `js/pages/championship.js` | Drivers and constructors tables with search and sorting. |
| `js/pages/drivers.js` | Driver analytics: pace, sectors, stints, consistency, season results. |
| `js/pages/timing.js` | Timing tower, session selection, race control feed, lap history, controlled polling. |
| `js/pages/weather.js`, `tyres.js`, `strategy.js` | Placeholders that render a "not built yet" state. |
| `js/data/mockData.js` | Synthetic sample data used in sample mode. |
| `js/data/model.js` | Pure estimation functions for lap time, pit windows and strategies. |

## 5. Data honesty

The UI labels the origin of each panel. The values below are **not** recorded race data:

- Anything with `meta.source = sample`.
- Tyre degradation curves, pit windows and strategy comparisons (modelled in `model.js`).
- The track outline on the Next Grand Prix card, which is schematic.

## 6. Testing and CI

- Backend tests: `python -m pytest -v` from `backend/`. Provider calls are mocked with `respx`, and `conftest.py` clears the cache before and after each test.
- CI: `.github/workflows/backend-tests.yml` runs the same command with Python 3.12 on pushes and PRs to `main`. It uses read-only repository permissions and no secrets.
- There are no frontend tests.

## 7. Known limitations

- The cache is per-process and in memory, so it resets on restart and is not shared across workers.
- There are no retries or rate limiting on provider calls.
- `BACKEND_HOST` and `BACKEND_PORT` are loaded into settings but the bind address is set on the Uvicorn command line.
- The frontend's backend URL is hard-coded in `frontend/js/config.js`.
- There is no deployment configuration.
