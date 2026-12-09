# Repository Metadata

These settings live in the GitHub web interface and cannot be changed from the repository files. Apply them manually.

## Description

> Formula 1 Analytics and Live Timing Platform built with Python, FastAPI, JavaScript and real-world racing data APIs.

Where to set it: repository home page → the gear icon next to **About** → *Description*. Optionally add a website URL once the project is deployed.

## Topics

`formula1` · `f1-analytics` · `fastapi` · `python` · `javascript` · `motorsport` · `live-timing` · `data-visualization` · `openf1`

Set them in the same **About** dialog under *Topics*.

## Social preview image (concept)

GitHub shows this card when the link is shared. Required size: **1280 x 640 px** (PNG or JPG, under 1 MB).

- **Background:** near-black (`#0B0B0F`) with a subtle diagonal carbon-fibre or grid texture and a faint red speed-line sweeping from bottom left to upper right.
- **Wordmark (left, large):** "F1 PULSE" in a bold italic sans-serif, white, with "PULSE" in racing red (`#E10600`). A small ECG-style pulse line runs through or under the wordmark, ending in a lap-timer dot.
- **Tagline (under the wordmark, small caps, grey):** EVERY LAP. EVERY SECOND. EVERY STRATEGY.
- **Right side:** a cropped, tilted view of the real Overview or Timing screenshot inside a rounded frame (use an authentic screenshot, not a mockup), or a stylized lap-time line chart in Chart.js colours.
- **Footer strip:** "Python · FastAPI · JavaScript · Chart.js" in small grey text, and `github.com/ashutoshkumar123-QN/F1-PULSE`.
- **Avoid:** official F1 or FIA logos, team logos, and photos you do not have rights to.

To upload: repository **Settings → General → Social preview → Edit → Upload an image**.

## Other settings worth checking

- **Settings → General → Features:** Issues on, Wikis off (docs live in `docs/`), Projects optional.
- **Settings → Branches:** optionally protect `main` and require the *Backend Tests* check to pass before merging (the check appears after the workflow has run once).
- **Actions → General:** make sure Actions are allowed, otherwise the test badge will not update.
