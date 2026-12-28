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


def photo(path):
    start = 3 * 60
    for i, count, image in frames(path, start):
        check_edge(image, path, i)
        gray = cv2.cvtColor(cv2.resize(image, (540, 540), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        if i == start:
            first = gray
        if i == count - 12:
            stopped = gray
        if i > count - 12:
            assert cv2.absdiff(stopped, gray).mean() < 1, f"{path.name} still moving at cut"

    # Track landscape features clear of the fixed type and the frame edges.
    points = cv2.goodFeaturesToTrack(first[90:400, 70:470], 250, 0.01, 5)
    points += np.array([70, 90], np.float32)
    end, found, _ = cv2.calcOpticalFlowPyrLK(first, gray, points, None, winSize=(31, 31), maxLevel=4)
    dx, dy = np.median((end - points)[found.ravel() > 0, 0], axis=0)
    print(f"{path.name} tilt at 540 px, x {dx:.2f}, y {dy:.2f}")
    assert abs(dx) < 2 and 35 < dy < 55, f"Expected an upward tilt in {path.name}"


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
        photo(path)
    making(folder / "1-making.mp4")
