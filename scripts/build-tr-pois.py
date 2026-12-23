#!/usr/bin/env python3
"""
Build compact offline Turkey POI pack (`data/tr-pois.json`) from Geofabrik turkey-latest.osm.pbf.

Requirements (run in GitHub Actions or local machine with pyosmium):
    pip install osmium
    python3 scripts/build-tr-pois.py turkey-latest.osm.pbf data/tr-pois.json
"""
import json
import sys
import time
from pathlib import Path

try:
    import osmium
except ImportError:
    print("Missing dependency: pip install osmium", file=sys.stderr)
    sys.exit(1)

WATER_AMENITY = {"drinking_water", "water_point", "fountain"}
WATER_MAN_MADE = {"water_well", "cistern"}
HEALTH_AMENITY = {"pharmacy", "clinic", "hospital", "doctors"}
SHELTER_TOURISM = {"alpine_hut", "wilderness_hut"}
CAMP_TOURISM = {"camp_site", "caravan_site"}
VILLAGE_PLACE = {"village", "hamlet", "town"}
SHOP_VALUES = {"convenience", "supermarket", "general", "bakery", "grocery"}


def classify(tags):
    amenity = tags.get("amenity")
    natural = tags.get("natural")
    man_made = tags.get("man_made")
    tourism = tags.get("tourism")
    place = tags.get("place")
    shop = tags.get("shop")

    if amenity in WATER_AMENITY or natural == "spring" or man_made in WATER_MAN_MADE:
        seasonal = (
            tags.get("seasonal") == "yes"
            or tags.get("intermittent") == "yes"
            or man_made == "cistern"
            or natural == "spring"
        )
        return ("water", amenity or natural or man_made, 1 if seasonal else 0)
    if amenity == "shelter" or tourism in SHELTER_TOURISM:
        return ("shelter", tourism or amenity, 0)
    if tourism in CAMP_TOURISM:
        return ("camp", tourism, 0)
    if amenity in HEALTH_AMENITY:
        return ("health", amenity, 0)
    if shop in SHOP_VALUES:
        return ("shop", shop, 0)
    if tourism == "viewpoint":
        return ("viewpoint", "viewpoint", 0)
    if place in VILLAGE_PLACE or tourism == "guest_house":
        return ("village", place or tourism, 0)
    if man_made == "mast" or tags.get("tower:type") == "communication":
        return ("tower", tags.get("tower:type") or man_made, 0)
    return None


class PoiHandler(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.pois = []

    def node(self, n):
        if not n.tags:
            return
        res = classify(n.tags)
        if res is None:
            return
        category, sub_type, seasonal = res
        name = n.tags.get("name") or n.tags.get("name:tr") or n.tags.get("name:en") or ""
        # Compact tuple: [osm_id, lat, lon, category, subType, name, seasonal]
        self.pois.append([
            f"n:{n.id}",
            round(n.location.lat, 5),
            round(n.location.lon, 5),
            category,
            sub_type,
            name,
            seasonal,
        ])


def main():
    if len(sys.argv) < 3:
        print("Usage: python3 scripts/build-tr-pois.py <turkey-latest.osm.pbf> <data/tr-pois.json>")
        sys.exit(1)

    pbf_path = Path(sys.argv[1])
    out_path = Path(sys.argv[2])
    out_path.parent.mkdir(parents=True, exist_ok=True)

    handler = PoiHandler()
    handler.apply_file(str(pbf_path))

    payload = {
        "region": "TR",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "count": len(handler.pois),
        "pois": handler.pois,
    }
    out_path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_mb = out_path.stat().st_size / (1024 * 1024)
    print(f"Wrote {len(handler.pois)} POIs to {out_path} ({size_mb:.2f} MB)")


if __name__ == "__main__":
    main()
