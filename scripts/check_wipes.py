"""Check the demo's encoded comparison shots for divider flashes and camera drift."""

import argparse
from pathlib import Path

import cv2
import numpy as np


def frames(path, start):
    video = cv2.VideoCapture(str(path))
    try:
        assert video.get(cv2.CAP_PROP_FPS) == 60, path
        count = int(video.get(cv2.CAP_PROP_FRAME_COUNT))
        video.set(cv2.CAP_PROP_POS_FRAMES, start)
        for i in range(start, count):
            ok, image = video.read()
            assert ok, (path, i)
            yield i, count, image
    finally:
        video.release()


def check_edge(image, path, i):
    # The original bug lit the last three columns for individual frames.
    # A full-height white line survives compression even at draft resolution.
    assert image[:, -1].mean() < 235, f"Divider returned in {path.name} at frame {i}"


def check_tilt(path, start, reverse=False):
    samples = []
    for i, count, image in frames(path, start):
        check_edge(image[:, ::-1] if reverse else image, path, i)
        gray = cv2.cvtColor(cv2.resize(image, (540, 540), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        if (i - start) % 4 == 0:
            samples.append(gray)
        if i == count - 12:
            stopped = gray
        if i > count - 12:
            assert cv2.absdiff(stopped, gray).mean() < 1, f"{path.name} still moving at cut"

    # Track through the arc in small steps. Reject paths that don't retrace
    # in reverse, such as specular highlights sweeping across the water.
    first = samples[0]
    mask = np.zeros_like(first)
    mask[80:455, 65:475] = 255
    points = cv2.goodFeaturesToTrack(first, 800, 0.002, 6, mask=mask)
    end = points.copy()
    valid = np.ones(len(points), dtype=bool)
    opts = dict(winSize=(21, 21), maxLevel=2)
    for prev, curr in zip(samples, samples[1:] + [gray]):
        target, found, _ = cv2.calcOpticalFlowPyrLK(prev, curr, end, None, **opts)
        back, retraced, _ = cv2.calcOpticalFlowPyrLK(curr, prev, target, None, **opts)
        valid &= (found.ravel() > 0) & (retraced.ravel() > 0)
        valid &= np.linalg.norm((back - end)[:, 0], axis=1) < 0.9
        end = target

    # Near the horizon a single plane cannot fit the entire curved surface.
    # Use features within the central third to estimate motion at the pivot.
    center = (first.shape[0] - 1) / 2
    valid &= np.linalg.norm(points[:, 0] - center, axis=1) < first.shape[0] / 6
    assert valid.sum() > 25, f"Too few features at the center of {path.name}"
    plane, inliers = cv2.findHomography(points[valid] - center, end[valid] - center, cv2.RANSAC, 2)
    assert plane is not None and inliers.sum() > 25, f"Too few stable features in {path.name}"
    shift = plane[:2, 2]
    # One direction retains its scale while the other becomes foreshortened.
    jacobian = plane[:2, :2] - np.outer(shift, plane[2, :2])
    wide, narrow = np.linalg.svd(jacobian, compute_uv=False)
    drift = np.linalg.norm(shift)
    print(f"{path.name} estimated center shift {drift:.2f} px at 540 px, scales {wide:.2f}, {narrow:.2f}")
    assert drift < 6, f"Center drifted in {path.name}"
    assert 0.9 < wide < 1.12 and narrow < 0.93, f"Expected foreshortening in {path.name}"


def making(path):
    # Inspect both sides of the halfway wipe against the two full images.
    # Omit the labels, captions, divider and the shadow around the divider.
    views = {}
    for i, _, image in frames(path, 0):
        if any(a <= i / 60 < b for a, b in [(1.3, 1.5), (8.1, 9.4), (10.8, 12.7), (13.9, 15.4)]):
            check_edge(image, path, i)
        if i / 60 in (8.6, 10.1, 11.5):
            views[i / 60] = cv2.resize(image, (540, 540), interpolation=cv2.INTER_AREA)
    volume, split, detail = (views[t] for t in (8.6, 10.1, 11.5))
    for area, expected in [(np.s_[90:440, :235], detail), (np.s_[90:440, 305:], volume)]:
        error = cv2.absdiff(split[area], expected[area]).mean()
        contrast = cv2.absdiff(detail[area], volume[area]).mean()
        print(f"Detail wipe error {error:.2f}, difference between layers {contrast:.2f}")
        assert error < 0.2 * contrast, "Expected a wipe between two distinct cloud layers"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("shots", type=Path, help="Directory of individual encoded shots")
    folder = parser.parse_args().shots
    photos = sorted(folder.glob("*-photo-*.mp4"))
    assert photos, "Missing photograph comparisons"
    for path in photos:
        check_tilt(path, 3 * 60)
    sequence = folder / "1-making.mp4"
    making(sequence)
    check_tilt(sequence, round(16.6 * 60), reverse=True)
