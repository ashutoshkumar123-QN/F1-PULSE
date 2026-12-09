# Data Flow

## Standard backend request

Every endpoint follows the same pattern: check the cache, fetch on a miss, normalize, store, respond.

```mermaid
sequenceDiagram
    participant B as Browser (api.js)
    participant R as Router
    participant S as Service
    participant C as TTLCache
    participant P as Provider API

    B->>R: GET /api/v1/standings/drivers?season=2025
    R->>S: get_driver_standings("2025")
    S->>C: get(key)
    alt cache hit
        C-->>S: normalized result
    else cache miss
        S->>P: HTTPX GET (timeout from config)
        P-->>S: provider JSON
        S->>S: normalize to Pydantic models
        S->>C: set(key, result, ttl)
    end
    S-->>R: models
    R-->>B: { data, meta: { source: "backend", fetchedAt, note } }
```

Provider errors do not populate the cache. They surface as HTTP 404 / 502 / 504 from the service layer.

## Live timing feed

`GET /api/v1/timing/feed?session=<key>` composes one response from several OpenF1 endpoints fetched in parallel (sessions, drivers, intervals, laps, stints, race control, weather). If some of them fail, the backend returns what it has and puts a note in `meta.note` (covered by `test_timing_feed_partial_failure`).

```mermaid
flowchart TD
    REQ[GET /timing/feed?session=KEY] --> VAL{numeric key?}
    VAL -- no --> E400[HTTP 400]
    VAL -- yes --> CK{cached?}
    CK -- yes --> OUT
    CK -- no --> PAR[Fetch in parallel from OpenF1:<br/>sessions, drivers, intervals, laps,<br/>stints, race control, weather]
    PAR --> MERGE[Merge per driver:<br/>position, gaps, sectors,<br/>tyre compound and age, pit status]
    MERGE --> BEST[Derive sector bests<br/>and session info]
    BEST --> STORE[Cache for 8 s]
    STORE --> OUT[Return data + meta.note if partial]
```

The Live Timing page (`frontend/js/pages/timing.js`) starts an 8-second polling timer only when the selected session's status is `Live`, skips polls while the browser tab is hidden, and never overlaps requests.

## Frontend data source selection

```mermaid
flowchart TD
    CALL[Page calls api.js function] --> MODE{Mode}
    MODE -- sample --> SAMPLE[Return mockData.js copy<br/>meta.source = sample]
    MODE -- live --> BACK[Try FastAPI backend]
    BACK -- ok --> BOUT[meta.source = backend]
    BACK -- fails --> FB{Direct provider<br/>adapter exists?}
    FB -- "yes: standings, calendar,<br/>season summary, next race,<br/>weather, driver results,<br/>timing sessions" --> DIRECT[Browser calls Jolpica /<br/>Open-Meteo / OpenF1<br/>meta.source = provider]
    FB -- "no: driver lap data,<br/>timing feed" --> ERR[ApiError shown in the UI]
```

Strategy and tyre figures on the Overview page come from `getRaceIntelligence()`, which always returns modelled estimates computed in the browser; the Overview panels label them `estimate`.
