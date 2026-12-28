"""Check that changing ocean phases move the water and leave dry sand in place."""

import argparse

import numpy as np
from stills import stage


def check(shot):
    # Hold the camera, Sun, and exposure fixed at the start of the final
    # hover. The fast motion and previous shoreline error coincide here.
    def render(t):
        return shot(
            flight="path",
            time=22,
            id=0,
            size=[972, 972],
            options={"stops": -0.06, "time": t},
        ).astype(np.int16)

    frames = np.stack([render(t) for t in np.linspace(10.5, 14.5, 21)])
    spread = np.ptp(frames, axis=0).max(axis=2)
    # Rectangles lie inside the beach, to the right of the tip, and in
    # the foreground sea. Stay clear of the intentionally moving wet edge.
    sand = spread[432:448, 15:505]
    water = spread[443:705, 807:959]
    print(f"Dry sand peak change {sand.max()}, open sea mean range {water.mean():.2f}")
    assert sand.max() <= 1, "Water appeared inside the dry beach"
    assert water.mean() > 5, "Ocean phases are frozen"
    # At sunset the shaded beach should read as a silhouette against the
    # reflected sky. Compare both sides of the same band over all phases.
    strip = frames[:, 432:448] @ np.array([0.114, 0.587, 0.299])  # BGR
    beach, sea = strip[:, :, 15:505], strip[:, :, 807:959]
    print(f"Mean brightness on dry sand {beach.mean():.1f}, sea {sea.mean():.1f}")
    assert beach.mean() < 0.7 * sea.mean(), "Beach as bright as reflected sky"
    assert beach.std() > 2, "Lost all detail in the sand"
    assert np.array_equal(frames[0], render(10.5)), (
        "Replaying the same time changed the waves"
    )

    # Nalu stores whole 64-second turns separately to preserve precision.
    # Crossing the boundary must cause no more motion than an ordinary step.
    seq = [render(64 + i / 60)[510:772] for i in (-2, -1, 0, 1, 2)]
    motion = np.abs(np.diff(seq, axis=0)).mean(axis=(1, 2, 3))
    print("Mean frame changes across wave clock rollover", motion.round(2))
    assert motion[1] < 1.5 * np.median(motion), "Wave clock jumped"


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--browser")
    p.add_argument("--bind", default="127.0.0.1")
    args = p.parse_args()
    with stage(browser=args.browser, bind=args.bind) as shot:
        check(shot)
