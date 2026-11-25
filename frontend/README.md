# F1 PULSE — frontend

Vanilla HTML/CSS/ES modules. Chart.js and Lucide are vendored in `assets/vendor/` (no build step).

## Run
ES modules need HTTP, so serve the folder (double-clicking index.html will not work):

    cd frontend && python3 -m http.server 8000   # then open http://localhost:8000

## Data
- `js/api.js` is the only module the UI talks to. Default mode is **sample** (synthetic, labelled in the UI).
- Settings → "Use live public APIs" switches standings, calendar and weather to Jolpica F1 and Open-Meteo.
- OpenF1 (timing, laps, stints) and a FastAPI backend (`CONFIG.urls.backend`) are stubbed for Phase 2+.

## Hero image
Drop a licensed photo at `assets/images/hero.jpg`; it is layered over the built-in illustration automatically.
