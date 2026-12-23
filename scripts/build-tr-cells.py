#!/usr/bin/env python3
"""
Build compact offline Turkey cell tower pack (`data/tr-cells.json`) from OpenCelliD MCC=286 CSV (.csv or .csv.gz).

Source / Attribution: OpenCelliD (https://opencellid.org), CC BY-SA 4.0.
Data contains crowdsourced estimated tower locations (not official operator coverage maps).

Usage:
    # Option A: From already downloaded 286.csv.gz (recommended — keeps token off CLI)
    python3 scripts/build-tr-cells.py ~/Downloads/286.csv.gz data/tr-cells.json

    # Option B: Auto-download using OPENCELLID_TOKEN env var
    OPENCELLID_TOKEN=... python3 scripts/build-tr-cells.py --download data/tr-cells.json
"""
import csv
import gzip
import io
import json
import math
import os
import sys
import time
import urllib.request
from pathlib import Path

TR_BOUNDS = (35.8, 42.2, 25.5, 45.0)  # south, north, west, east
TR_MCC = "286"
GRID_M = 300.0  # ~300 m grid cell clustering collapses sectors on the same mast

# Bitmasks kept small for compact JSON
MNC_MASK = {
    "1": 1, "01": 1,           # Turkcell
    "2": 2, "02": 2,           # Vodafone
    "3": 4, "03": 4,           # Turk Telekom (Avea/TT)
    "4": 4, "04": 4,
    "5": 4, "05": 4,
}
RAT_MASK = {
    "GSM": 1,
    "UMTS": 2,
    "LTE": 4,
    "NR": 8,
}


def open_text_auto(path: Path):
    if path.suffix == ".gz":
        return gzip.open(path, "rt", encoding="utf-8", errors="ignore", newline="")
    return path.open("rt", encoding="utf-8", errors="ignore", newline="")


def download_tr_csv_gz(token: str, dest: Path):
    url = f"https://opencellid.org/ocid/downloads?token={token}&file=cell_towers.csv.gz"
    req = urllib.request.Request(url, headers={"User-Agent": "ULAK-Offline-Builder/1.0"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        ctype = (resp.headers.get("Content-Type") or "").lower()
        data = resp.read()
    # Guard against HTML error pages / JSON rate-limit messages
    if "html" in ctype or (len(data) < 4096 and data.lstrip().startswith((b"{", b"<"))):
        raise RuntimeError(f"OpenCelliD did not return a CSV.gz archive (status/type: {ctype})")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)


def parse_and_cluster(fh, grid_m: float = GRID_M):
    # OpenCelliD CSV columns (with or without header):
    # radio,mcc,net,area,cell,unit,lon,lat,range,samples,changeable,created,updated,averageSignal
    south, north, west, east = TR_BOUNDS
    lat_step = grid_m / 111320.0
    # Use mid-Turkey cos(lat) ~ 0.777 for lon grid binning
    lon_step = grid_m / (111320.0 * math.cos(math.radians(39.0)))

    buckets = {}  # (gy, gx) -> [w_lat, w_lon, weight_sum, mnc_mask, rat_mask, samples_sum]
    raw_rows = 0
    kept_rows = 0

    reader = csv.reader(fh)
    for row in reader:
        if len(row) < 10:
            continue
        radio = row[0].strip().upper()
        if radio == "RADIO":
            continue  # header line
        raw_rows += 1
        mcc = row[1].strip()
        if mcc != TR_MCC:
            continue

        rat_bit = RAT_MASK.get(radio, 0)
        if not rat_bit:
            continue
        mnc_bit = MNC_MASK.get(row[2].strip(), 0)
        if not mnc_bit:
            continue

        try:
            lon = float(row[6])
            lat = float(row[7])
            samples = max(1, int(float(row[9])))
        except ValueError:
            continue

        if not (south <= lat <= north and west <= lon <= east):
            continue

        kept_rows += 1
        gy = int(lat / lat_step)
        gx = int(lon / lon_step)
        key = (gy, gx)

        # Weight centroid by sqrt(samples) so noisy high-count cells don't dominate excessively
        w = math.sqrt(samples)
        b = buckets.get(key)
        if b is None:
            buckets[key] = [lat * w, lon * w, w, mnc_bit, rat_bit, samples]
        else:
            b[0] += lat * w
            b[1] += lon * w
            b[2] += w
            b[3] |= mnc_bit
            b[4] |= rat_bit
            b[5] += samples

    cells = []
    for w_lat, w_lon, w_sum, mnc_mask, rat_mask, samples_sum in buckets.values():
        lat = round(w_lat / w_sum, 5)
        lon = round(w_lon / w_sum, 5)
        cells.append([lat, lon, mnc_mask, rat_mask, int(samples_sum)])

    return raw_rows, kept_rows, cells


def main():
    if len(sys.argv) < 3:
        print("Usage: python3 scripts/build-tr-cells.py <286.csv.gz|--download> <data/tr-cells.json>")
        sys.exit(1)

    src_arg = sys.argv[1]
    out_path = Path(sys.argv[2])
    out_path.parent.mkdir(parents=True, exist_ok=True)

    temp_dl = None
    if src_arg == "--download":
        token = os.environ.get("OPENCELLID_TOKEN", "").strip()
        if not token:
            print("Missing OPENCELLID_TOKEN environment variable.", file=sys.stderr)
            sys.exit(1)
        temp_dl = Path("/tmp/ulak-286.csv.gz")
        print("Downloading OpenCelliD MCC=286 archive...")
        download_tr_csv_gz(token, temp_dl)
        src_path = temp_dl
    else:
        src_path = Path(src_arg)
        if not src_path.exists():
            print(f"Input file not found: {src_path}", file=sys.stderr)
            sys.exit(1)

    try:
        with open_text_auto(src_path) as fh:
            raw_rows, kept_rows, cells = parse_and_cluster(fh, grid_m=GRID_M)
    finally:
        if temp_dl and temp_dl.exists():
            temp_dl.unlink()

    payload = {
        "region": "TR",
        "source": "OpenCelliD",
        "license": "CC-BY-SA-4.0",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "gridM": int(GRID_M),
        "rawRows": kept_rows,
        "count": len(cells),
        # Compact tuple: [lat, lon, mncMask (1=TCELL,2=VF,4=TT), ratMask (1=2G,2=3G,4=4G,8=5G), samples]
        "cells": cells,
    }
    out_path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_mb = out_path.stat().st_size / (1024 * 1024)
    print(f"Processed {raw_rows} rows ({kept_rows} TR valid) -> {len(cells)} clustered towers ({size_mb:.2f} MB) -> {out_path}")


if __name__ == "__main__":
    main()
