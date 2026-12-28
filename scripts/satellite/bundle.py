"""Get the satellite scans for app/sky from the release, or pack new ones for it.

    python3 scripts/satellite/bundle.py          download, verify and unpack
    python3 scripts/satellite/bundle.py --pack   write data/sky/sky.zip and record its checksum

The scans take about 220 MB, so they are not in git. The page workflow runs this script too.
Without them the app still runs, and the weather analysis draws all clouds.
"""

import argparse
import hashlib
import json
import shutil
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RECORD = Path(__file__).with_name("bundle.json")
SKY = ROOT / "app" / "sky"
KINDS = {".webp", ".png", ".json"}


def digest(path):
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def pack(out):
    names = sorted(p for p in SKY.rglob("*") if p.is_file() and p.suffix in KINDS)
    # Fixed dates and order give the same checksum for the same scans.
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:
        for p in names:
            z.writestr(zipfile.ZipInfo(str(p.relative_to(SKY)), (2025, 3, 10, 0, 0, 0)), p.read_bytes())
    record = json.loads(RECORD.read_text())
    record["sha256"] = digest(out)
    RECORD.write_text(json.dumps(record, indent=2) + "\n")
    print(f"{out}: {len(names)} files, {out.stat().st_size / 1e6:.0f} MB, sha256 {record['sha256']}")


def fetch(force):
    record = json.loads(RECORD.read_text())
    mark = SKY / "bundle.sha256"
    if not force and SKY.exists() and (not mark.exists() or mark.read_text() == record["sha256"]):
        print("app/sky is in place. Use --force to replace it.")
        return
    SKY.mkdir(parents=True, exist_ok=True)
    part = SKY / "sky.zip.part"
    with urllib.request.urlopen(record["url"]) as r, open(part, "wb") as f:
        shutil.copyfileobj(r, f, 1 << 20)
    if digest(part) != record["sha256"]:
        part.unlink()
        raise SystemExit("The download does not match its checksum.")
    with zipfile.ZipFile(part) as z:
        z.extractall(SKY)
        print(f"Unpacked {len(z.namelist())} files into app/sky.")
    part.unlink()
    mark.write_text(record["sha256"])


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--pack", action="store_true")
    p.add_argument("--force", action="store_true")
    args = p.parse_args()
    if args.pack:
        pack(ROOT / "data" / "sky" / "sky.zip")
    else:
        fetch(args.force)
