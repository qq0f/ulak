#!/usr/bin/env python3
"""
Build compact global 4x4-degree cell tower tiles (`data/cells/`) from OpenCelliD `cell_towers.csv.gz`.

Source / Attribution: OpenCelliD (https://opencellid.org), CC BY-SA 4.0.
Outputs:
  data/cells/manifest.json
  data/cells/t_<latFloor>_<lonFloor>.json   (compact tuples: [lat, lon, mncMask, ratMask, samples])

Usage:
  python3 scripts/build-global-cells.py ~/Downloads/cell_towers.csv.gz data/cells
"""
import csv
import gzip
import json
import math
import shutil
import sys
import time
from collections import defaultdict
from pathlib import Path

TILE_DEG = 4  # 4x4 deg keeps tile count compact for GitHub/Pages while staying lightweight per route
CLUSTER_DEG_LAT = 300.0 / 111320.0  # ~300 m physical tower clustering

TR_MCC = "286"
TR_MNC_MASK = {
    "1": 1, "01": 1,           # Turkcell
    "2": 2, "02": 2,           # Vodafone
    "3": 4, "03": 4,           # Turk Telekom
    "4": 4, "04": 4,
    "5": 4, "05": 4,
}
RAT_MASK = {
    "GSM": 1,
    "UMTS": 2,
    "LTE": 4,
    "NR": 8,
}


def tile_key(lat: float, lon: float) -> str:
    ty = int(math.floor(lat / TILE_DEG)) * TILE_DEG
    tx = int(math.floor(lon / TILE_DEG)) * TILE_DEG
    return f"{ty}_{tx}"


def build_tiles(src_path: Path, out_dir: Path):
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    # Cluster per 4x4 tile directly to keep memory organized
    # tile_buckets[tkey][(gy, gx)] = [w_lat, w_lon, w_sum, mnc_mask, rat_mask, samples_sum]
    tile_buckets = defaultdict(dict)

    raw_rows = 0
    kept_rows = 0
    opener = gzip.open if src_path.suffix == ".gz" else open

    with opener(src_path, "rt", encoding="utf-8", errors="ignore", newline="") as fh:
        reader = csv.reader(fh)
        for row in reader:
            if len(row) < 10:
                continue
            radio = row[0].strip().upper()
            if radio == "RADIO":
                continue
            raw_rows += 1

            rat_bit = RAT_MASK.get(radio, 0)
            if not rat_bit:
                continue

            mcc = row[1].strip()
            if mcc == TR_MCC:
                mnc_bit = TR_MNC_MASK.get(row[2].strip(), 0)
                if not mnc_bit:
                    continue
            else:
                # Non-TR carriers are grouped as generic "any operator" (bitmask 7)
                mnc_bit = 7

            try:
                lon = float(row[6])
                lat = float(row[7])
                samples = max(1, int(float(row[9])))
            except ValueError:
                continue

            if not (-85.0 <= lat <= 85.0 and -180.0 <= lon <= 180.0):
                continue

            kept_rows += 1
            tkey = tile_key(lat, lon)
            cos_lat = max(0.2, math.cos(math.radians(lat)))
            lon_step = CLUSTER_DEG_LAT / cos_lat
            gy = int(math.floor(lat / CLUSTER_DEG_LAT))
            gx = int(math.floor(lon / lon_step))
            ckey = (gy, gx)

            w = math.sqrt(samples)
            buckets = tile_buckets[tkey]
            b = buckets.get(ckey)
            if b is None:
                buckets[ckey] = [lat * w, lon * w, w, mnc_bit, rat_bit, samples]
            else:
                b[0] += lat * w
                b[1] += lon * w
                b[2] += w
                b[3] |= mnc_bit
                b[4] |= rat_bit
                b[5] += samples

    total_towers = 0
    total_bytes = 0
    max_tile_bytes = 0
    tile_names = []

    for tkey in sorted(tile_buckets.keys()):
        buckets = tile_buckets[tkey]
        cells = []
        for w_lat, w_lon, w_sum, mnc_mask, rat_mask, samples_sum in buckets.values():
            cells.append([
                round(w_lat / w_sum, 4),
                round(w_lon / w_sum, 4),
                mnc_mask,
                rat_mask,
                int(samples_sum),
            ])
        total_towers += len(cells)
        payload = json.dumps(cells, separators=(",", ":"))
        tpath = out_dir / f"t_{tkey}.json"
        tpath.write_text(payload, encoding="utf-8")
        sz = tpath.stat().st_size
        total_bytes += sz
        if sz > max_tile_bytes:
            max_tile_bytes = sz
        tile_names.append(tkey)

    manifest = {
        "source": "OpenCelliD",
        "license": "CC-BY-SA-4.0",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "tileDeg": TILE_DEG,
        "rawRows": kept_rows,
        "totalTowers": total_towers,
        "tileCount": len(tile_names),
        "tiles": tile_names,
    }
    mpath = out_dir / "manifest.json"
    mpath.write_text(json.dumps(manifest, separators=(",", ":")), encoding="utf-8")
    total_bytes += mpath.stat().st_size

    print(
        f"Processed {raw_rows} rows ({kept_rows} valid) -> {total_towers} clustered towers "
        f"across {len(tile_names)} tiles | total={total_bytes/(1024*1024):.2f} MB | "
        f"max_tile={max_tile_bytes/1024:.1f} KB -> {out_dir}"
    )


def main():
    if len(sys.argv) < 3:
        print("Usage: python3 scripts/build-global-cells.py <cell_towers.csv.gz> <data/cells>")
        sys.exit(1)
    src = Path(sys.argv[1])
    if not src.exists():
        print(f"Input not found: {src}", file=sys.stderr)
        sys.exit(1)
    build_tiles(src, Path(sys.argv[2]))


if __name__ == "__main__":
    main()
