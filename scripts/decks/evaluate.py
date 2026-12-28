"""Compare the integrated browser shader against the matching CUDA images."""

import argparse
from pathlib import Path

import numpy as np
from capture import HELD_OUT, LIGHTS, OUT


def errors(name, base, shader):
    for idx in range(len(LIGHTS)):
        key = f"{name}-{idx}"
        old = np.load(base / f"{key}.npy")
        new = np.load(shader / f"{key}.npy")
        np.testing.assert_array_equal(old[:, :, 1:], new[:, :, 1:])
        trace = np.fromfile(base / f"{key}.f32", "f").reshape(*old.shape[:2], 4)
        mask = (trace[:, :, 3] > 0.1) & (old[:, :, 1] > 0.1) & (old[:, :, 2] < 0.55)
        ref = trace[:, :, :3].sum(2)
        yield np.abs(np.stack([old[:, :, 0] - ref, new[:, :, 0] - ref], 2)[mask])


def measure(name, base=OUT / "raw", shader=OUT / "shader"):
    err = np.concatenate(list(errors(name, base, shader)))
    before, after = err.mean(0, dtype=np.float64)
    return len(err), before, after


def by_altitude(base=OUT / "raw", shader=OUT / "shader"):
    # Orbital views see the same patch with far fewer pixels. Report them
    # separately so the large close-ups cannot conceal a regression.
    groups = {"8–32 km": [], "1,200–1,450 km": []}
    for name in HELD_OUT:
        for config, err in zip(LIGHTS, errors(name, base, shader), strict=True):
            groups["8–32 km" if config[3] <= 32 else "1,200–1,450 km"].append(err)
    for label, samples in groups.items():
        err = np.concatenate(samples)
        yield label, len(err), *err.mean(0, dtype=np.float64)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--reference", type=Path, default=OUT / "raw")
    p.add_argument("--shader", type=Path, default=OUT / "shader")
    args = p.parse_args()
    results = [(name, *measure(name, args.reference, args.shader)) for name in HELD_OUT]
    results.extend(by_altitude(args.reference, args.shader))
    for name, count, before, after in results:
        print(
            f"{name} {count:,} rays, MAE {before:.5f} -> {after:.5f} ({1 - after / before:.1%} reduction)"
        )
        if not (0 <= after < before):
            raise SystemExit("No improvement against path tracing")
