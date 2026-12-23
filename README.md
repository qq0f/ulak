# ULAK — Offline Route Briefing (Checkpoint 1 Web MVP)

**ULAK**, uzun mesafe yürüyüş `.gpx` rotalarını sunucusuz / cihaz içinde işleyip otomatik etaplara bölen, su/kamp/kaçış yolu risklerini çıkaran ve uçak modunda saklanan bir **rota brifing** uygulamasıdır.

- **Organic Maps tamamlayıcısıdır:** Canlı navigasyon için `enriched.gpx` çıktısı tek tıkla Organic Maps'e aktarılır.
- **OPSEC / Gizlilik:** Sıfır sunucu, sıfır API key, sıfır telemetri. GPX dosyası cihazdan dışarı çıkmaz.
- **Tasarım:** Anti-AI-slop, düz mat FOSS/OSM estetiği, sistem fontları, `tabular-nums`, koyu/açık tema, TR/EN.

## Hızlı Çalıştırma

Build adımı veya npm bağımlılığı yoktur:

```bash
cd ~/Documents/projects/ulak
python3 -m http.server 8080
```

Tarayıcıda `http://127.0.0.1:8080` aç.

## Birim Testleri

```bash
node tests/core.test.mjs
```

## Mimari (v1 Çekirdek)

- `src/gpx.js` — GPX okuma, temizleme, kopya/kopuk segment tespiti, ~120 m sadeleştirme, 22 km örtüşen API chunking.
- `src/elevation.js` — Open-Meteo Elevation (Copernicus GLO-90, 100 koord batch) + GPX fallback + eğim profili / dik çıkış uyarıları.
- `src/overpass.js` — Overpass API (`water`, `shelter`, `camp`, `village`, `road`, `tower`) mirror fallback + retry/backoff + OSM ID tekilleştirme.
- `src/suncalc.js` — Bağımsız offline gün ışığı / gün batımı / alacakaranlık hesabı.
- `src/analysis.js` — Naismith efor hesabı, akıllı etap bölme (köy → kamp/barınak → su → düz nokta), en uzun kuru aralık, **Su Taşıma Hesabı**, izole 3 bantlı sinyal olasılık modeli.
- `src/storage.js` — IndexedDB offline önbellek.
- `src/export.js` — Organic Maps uyumlu `enriched.gpx` ve tek dosyalık offline HTML raporu.
- `src/i18n.js` — TR (varsayılan) ve EN dil desteği.

## Veri Kaynakları ve Sınırlar

- **OSM / Overpass (`© OpenStreetMap contributors`):** Türkiye kırsalında su kaynakları eksik veya yazın kurumuş olabilir. Her raporda mevsimsel uyarı yer alır.
- **Open-Meteo / Copernicus DEM (90m):** Non-commercial kullanım içindir. İnternet yoksa GPX içindeki yükseklik kullanılır.
- **Sinyal olasılık modeli:** Kapsama garantisi değildir; kule, köy/yol ve yerel sırt-vadi yapısından üretilmiş ihtimal tahminidir.

## Yol Haritası

- **Checkpoint 1 (Mevcut):** Tarayıcıda çalışan tam analiz/bölme/offline kayıt/export hattı.
- **Checkpoint 2:** Saha haritası görünümü (PMTiles / Leaflet) & gerçek GPX testleri sonrası UI iyileştirme.
- **Checkpoint 3:** Capacitor + GitHub Actions (`build-apk.yml`) ile otomatik Android `.apk`.

## Android APK & IzzyOnDroid

- **App ID:** `io.github.qq0f.ulak`
- **Build pipeline:** `.github/workflows/build-apk.yml` (Capacitor Android + Node 22 + Java 21).
  - Normal `main` push: builds `ulak-<version>-debug.apk` as a workflow artifact (or signed release APK if keystore secrets are configured).
  - Tag push (`v1.0.0`): publishes a GitHub Release with the `.apk` attached (IzzyOnDroid-compatible; tag matches `versionName`).
- **Signing secrets (for signed release APK):** `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`.
- **Global cell tiles:** `data/cells/` (~71 MB, 875 files) is excluded from this repo and APK to keep both lightweight. Production/native builds lazy-load tiles from `https://qq0f.github.io/ulak-cells` (`window.ULAK_CELLS_BASE_URL`), falling back to bundled `data/tr-cells.json` offline in Turkey.
- **Fastlane metadata:** `fastlane/metadata/android/{en-US,tr-TR}/`.

## Lisans

MIT

## Data Sources & Attribution
- Map/POI data: © OpenStreetMap contributors (ODbL), built from Geofabrik Turkey extract (`data/tr-pois.json`).
- Estimated cell tower locations: © OpenCelliD (https://opencellid.org), licensed under CC BY-SA 4.0 (`data/tr-cells.json`). Gaps may reflect missing crowdsourced measurements rather than guaranteed lack of coverage.
