"""Expose saved, pre-update seed-1 renders in the optional three-way comparison."""

import argparse
import shutil
from pathlib import Path

from download import ROOT, sites
from pack import check_gps


def install(directory):
    src = [directory / (s["key"] + "-simulation.png") for s in sites()]
    stage = ROOT / "staging" / "previous"
    stage.mkdir(exist_ok=True, parents=True)
    copies = [Path(shutil.copyfile(path, stage / path.name)) for path in src]
    check_gps(copies)
    out = ROOT / "public" / "previous"
    out.mkdir(exist_ok=True)
    for image in copies:
        image.replace(out / image.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    install(parser.parse_args().directory)
