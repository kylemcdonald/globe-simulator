"""Trace matched camera rays using the volumes exported by capture.py."""

import argparse
import subprocess
from pathlib import Path

from capture import OUT, LIGHTS, PLACES

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--out", type=Path, default=OUT / "raw")
    p.add_argument("--paths", type=int, default=512)
    p.add_argument("--size", type=int, default=256)
    p.add_argument("--places", nargs="+", default=list(PLACES))
    p.add_argument("--lights", type=int, nargs="+", default=list(range(len(LIGHTS))))
    args = p.parse_args()
    for name in args.places:
        for i in args.lights:
            key = f"{name}-{i}"
            print(key, flush=True)
            subprocess.run(
                [
                    str(OUT / "trace"),
                    str(args.out / f"{name}.u8"),
                    str(args.out / f"{key}.f32"),
                    *map(str, [args.size if i < 6 else 40, args.paths, *LIGHTS[i]]),
                ],
                check=True,
            )
