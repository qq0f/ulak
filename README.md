<p align="center">
  <img src="assets/icon.svg" width="84" alt="ULAK icon" />
</p>

<h1 align="center">ULAK</h1>

<p align="center">
  Uzun mesafe yürüyüş rotaları (GPX / KML) için çevrimdışı rota brifingi uygulaması.
</p>

<p align="center">
  <a href="https://github.com/qq0f/ulak/actions/workflows/build-apk.yml"><img src="https://github.com/qq0f/ulak/actions/workflows/build-apk.yml/badge.svg" alt="Build Android APK" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/platform-Android%20%7C%20Web-lightgrey.svg" alt="Platform" />
</p>

<p align="center">
  <a href="#türkçe">Türkçe</a> · <a href="#english">English</a>
</p>

<p align="center">
  <img src="docs/screenshots/summary-v2.png" width="240" alt="ULAK özet ve yükseklik profili" />
  &nbsp;&nbsp;
  <img src="docs/screenshots/map-topo-v2.png" width="240" alt="ULAK topoğrafya haritası ve sinyal katmanı" />
  &nbsp;&nbsp;
  <img src="docs/screenshots/stages-v2.png" width="240" alt="ULAK etap kartları" />
</p>

---

## Türkçe

**ULAK**, herhangi bir `.gpx` veya `.kml` rotasını cihaz içinde işleyip günlük etaplara bölen, su aralıklarını, gün ışığı saatlerini ve tahmini baz istasyonu sinyalini çıkaran sunucusuz bir saha brifingi uygulamasıdır.

Hesap, analitik ve telemetri yoktur. Rota dosyaları cihazdan dışarı çıkmaz. Canlı navigasyon için **Organic Maps** uyumlu `enriched.gpx` çıktısı üretir.

### Özellikler

- **Akıllı etap bölme:** Naismith kuralıyla günlük hedef süreye göre köy, kamp/barınak veya su noktasına oturan etaplar.
- **Su taşıma hesabı:** Her etabın ve tüm rotanın en uzun susuz aralığına göre litre tahmini (`serin / ılıman / sıcak`).
- **Yükseklik ve gün ışığı:** Gömülü GPX/KML yüksekliğini kullanır; yoksa Open-Meteo DEM çeker. Gün doğumu, gün batımı ve alacakaranlık saatleri çevrimdışı hesaplanır.
- **Hibrit sinyal tahmini:** OpenCelliD baz istasyonu verisi, OSM kuleleri ve yerleşim yakınlığına dayalı 3 bantlı olasılık şeridi. Türkiye için operatör filtresi (`TCELL · VF · TT`).
- **Türkiye offline paketi:** `132.377` OSM POI ve `11.739` baz istasyonu APK içine gömülüdür; uçak modunda çalışır.
- **Global sinyal verisi:** Yurt dışı rotalarda yalnızca rotanın geçtiği tile'lar [`qq0f/ulak-cells`](https://qq0f.github.io/ulak-cells) üzerinden indirilir.
- **Etkileşimli harita:** Hem genel haritada hem etap detayında `OSM`, `Topo`, çevrimdışı şema, sinyal katmanı ve POI filtreleri.
- **Dışa aktarım:** `enriched.gpx` ve tek dosyalık çevrimdışı HTML raporu.

### Android APK İndir

- **Releases:** Yayınlanan sürümleri [GitHub Releases](https://github.com/qq0f/ulak/releases) sayfasından `.apk` olarak indirebilirsiniz.
- **Güncel derleme (Actions):** En son yeşil koşuyu [Actions → Build Android APK](https://github.com/qq0f/ulak/actions/workflows/build-apk.yml) altında açıp **Artifacts** bölümünden `ulak-1.0.0-debug.apk` dosyasını indirin.

### Web'de Çalıştır

```bash
git clone https://github.com/qq0f/ulak.git
cd ulak
python3 -m http.server 8080
```

Tarayıcıda `http://127.0.0.1:8080` adresini açın.

### Test

```bash
npm test
npm run build:www
```

### Veri Kaynakları ve Uyarı

- **OpenStreetMap / Geofabrik** (`ODbL`): Kırsal su kaynakları eksik veya yazın kurumuş olabilir; sahada teyit edin.
- **OpenCelliD** (`CC BY-SA 4.0`): Sinyal bantları kesin kapsama garantisi değildir.
- **Open-Meteo / Copernicus DEM (90m):** Yalnızca dosyada yükseklik yoksa ve çevrimiçi mod açıksa kullanılır.

### Lisans

Kaynak kodu [MIT](LICENSE) lisanslıdır.

---

## English

**ULAK** is a serverless, offline-first route briefing app that processes `.gpx` and `.kml` tracks on-device to split them into daily stages, estimate water carry across dry gaps, calculate daylight windows, and show rural cellular signal estimates.

No accounts, no analytics, no telemetry. Track files stay on your device. Exports `enriched.gpx` for use with **Organic Maps**.

### Features

- **Smart stage splitting:** Naismith effort calculation anchored to villages, camps/shelters, or water sources.
- **Water carry estimator:** Liter estimates based on the longest dry stretch of each stage and the full route (`cool / mild / hot`).
- **Elevation & daylight:** Uses embedded GPX/KML elevation first (Open-Meteo DEM fallback). Sunrise, sunset, and civil dusk are computed offline.
- **Hybrid signal model:** 3-band probability strip combining OpenCelliD towers, OSM fallback, and settlement proximity. Includes operator filter in Turkey (`TCELL · VF · TT`).
- **Bundled Turkey pack:** `132,377` OSM POIs and `11,739` cell towers embedded in the APK for airplane-mode use.
- **Global cell tiles:** International routes lazy-load only intersecting tiles from [`qq0f/ulak-cells`](https://qq0f.github.io/ulak-cells).
- **Interactive map:** `OSM`, `Topo`, offline schematic grid, signal overlay, and POI filters in both the main map and stage detail views.
- **Export:** `enriched.gpx` and standalone offline HTML reports.

### Download Android APK

- **Releases:** Download tagged builds directly from [GitHub Releases](https://github.com/qq0f/ulak/releases).
- **Latest CI build:** Open the latest green run in [Actions → Build Android APK](https://github.com/qq0f/ulak/actions/workflows/build-apk.yml) and download `ulak-1.0.0-debug.apk` from **Artifacts**.

### Run Locally (Web)

```bash
git clone https://github.com/qq0f/ulak.git
cd ulak
python3 -m http.server 8080
```

Open `http://127.0.0.1:8080`.

### Test

```bash
npm test
npm run build:www
```

### Data Sources & Caveats

- **OpenStreetMap / Geofabrik** (`ODbL`): Rural water sources may be missing or seasonal; always verify in the field.
- **OpenCelliD** (`CC BY-SA 4.0`): Signal bands are probability estimates, not coverage guarantees.
- **Open-Meteo / Copernicus DEM (90m):** Called only when track elevation is missing and online fetch is enabled.

### License

Source code is licensed under the [MIT License](LICENSE).
