# ULAK

**Offline-first route briefing tool for long-distance hiking GPX & KML tracks.**

[![Build Android APK](https://github.com/qq0f/ulak/actions/workflows/build-apk.yml/badge.svg)](https://github.com/qq0f/ulak/actions/workflows/build-apk.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Android%20%7C%20Web-lightgrey.svg)](https://github.com/qq0f/ulak/actions)

ULAK complements live navigation apps like **Organic Maps**. Use Organic Maps while walking; open ULAK before departure or in your tent to split a route into realistic daily stages, spot dry water gaps, check daylight windows, and estimate rural cellular signal — all **serverless and on-device**.

> **Zero telemetry · Zero accounts · Zero API keys.** Your GPX/KML files never leave your device.

---

## Key Features

| Area | What ULAK does |
| --- | --- |
| **Smart Stage Splitting** | Naismith effort calculation with anchor snapping (`village` → `camp/shelter` → `water` → flat spot) and editable target hiking hours. |
| **Water Carry Estimator** | Longest dry gap analysis with Naismith-based liter estimate (`cool` / `mild` / `hot` profiles + elevation bonus + 20% safety margin). |
| **Offline Turkey Pack** | Bundled `132,377` OSM POIs (`data/tr-pois.json`) and `11,739` OpenCelliD cell towers (`data/tr-cells.json`) — works out of the box in airplane mode. |
| **Hybrid Signal Model** | 3-band probability strip (`High` / `Uncertain` / `Likely dead zone`) combining OpenCelliD towers, OSM fallback, and village proximity. Includes TR operator filter (`TCELL · VF · TT`). |
| **Global Cell Tiles** | Optional lazy-loaded `4° × 4°` OpenCelliD tiles via [`qq0f/ulak-cells`](https://qq0f.github.io/ulak-cells) (~55–280 KB per route; no bloat in the APK). |
| **Daylight & Elevation** | Offline SunCalc sunrise/sunset/twilight (with regional DST estimation). Uses embedded GPX/KML elevation first; skips remote DEM calls when present. |
| **Interactive Map & Export** | Pinch-to-zoom route map with POI filters. Exports Organic Maps-ready `enriched.gpx` and self-contained offline HTML reports. |
| **Bilingual & Field-Ready** | Turkish & English UI, dark default + high-contrast daylight theme, no external fonts or trackers. |

---

## Download (Android APK)

- **CI builds:** Open the latest green run in [**Actions → Build Android APK**](https://github.com/qq0f/ulak/actions/workflows/build-apk.yml) and download `ulak-1.0.0-debug.apk` from **Artifacts** (~6.5 MB).
- **Releases & IzzyOnDroid:** Tagged releases (`v*`) attach an installable `.apk` directly to [**GitHub Releases**](https://github.com/qq0f/ulak/releases). Signing uses GitHub Secrets (`KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`) so updates keep a consistent keystore.
- **App ID:** `io.github.qq0f.ulak`
- **Metadata:** `fastlane/metadata/android/{en-US,tr-TR}/`

---

## Run Locally (Web)

No bundler or runtime dependencies are required:

```bash
git clone https://github.com/qq0f/ulak.git
cd ulak
python3 -m http.server 8080
```

Open `http://127.0.0.1:8080`.

### Tests & Capacitor Web Bundle

```bash
npm test             # runs tests/core.test.mjs
npm run build:www    # builds lightweight www/ bundle (excludes data/cells/)
```

---

## Architecture

```text
src/
├── gpx.js         # GPX/KML parser, cleanup, simplification, API chunking
├── elevation.js   # Open-Meteo Copernicus GLO-90 DEM + GPX elevation fallback
├── overpass.js    # Overpass API with mirror fallback, backoff, OSM ID dedup
├── tr-pack.js     # Bundled Turkey offline POI loader
├── cell-pack.js   # Lazy-loaded global 4°×4° tiles + bundled TR cell fallback
├── suncalc.js     # Standalone offline solar/twilight calculations
├── analysis.js    # Naismith stage splitting, water carry, hybrid signal model
├── map.js         # Lightweight canvas route map with pinch-to-zoom
├── export.js      # enriched.gpx & self-contained offline HTML (Capacitor Share)
├── storage.js     # IndexedDB offline route cache
├── i18n.js        # TR / EN strings
└── app.js         # UI state and event wiring
```

---

## Data Sources & Caveats

- **OpenStreetMap / Geofabrik** (`© OpenStreetMap contributors`, **ODbL**): Rural water sources may be unmapped or seasonal/dry in summer. Always verify critical water points locally.
- **OpenCelliD** (`© OpenCelliD`, **CC BY-SA 4.0**): Signal bands are probability estimates from crowdsourced tower locations — never a coverage guarantee.
- **Open-Meteo / Copernicus DEM (90m):** Used only when the track lacks embedded elevation and online fetch is enabled.

---

## License

Source code is licensed under the [MIT License](LICENSE). Bundled datasets remain under their respective open data licenses above.

---

*Özet (TR):* **ULAK**, uzun mesafe GPX/KML rotalarını cihaz içinde işleyip akıllı etaplara bölen, su/kamp/kaçış yolu risklerini ve tahmini baz istasyonu sinyalini çıkaran sunucusuz bir çevrimdışı rota brifingi uygulamasıdır. Türkiye POI ve baz istasyonu verisi APK içinde gömülüdür; rota dosyaları cihazdan dışarı çıkmaz.
