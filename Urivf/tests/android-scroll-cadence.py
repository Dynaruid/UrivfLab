# SPDX-License-Identifier: BSD-3-Clause
"""Measure visible scrolling in the Testbed 2 Release on a portrait Galaxy S25.

    python Urivf/tests/android-scroll-cadence.py DEVICE gallery
    python Urivf/tests/android-scroll-cadence.py DEVICE mixed

Requires adb, numpy and opencv-python. Force-starts Testbed 2 with its existing
data and removes the temporary recording after each run.
"""
import argparse
import json
import pathlib
import re
import subprocess
import tempfile
import time
import uuid
import xml.etree.ElementTree as ET

import cv2
import numpy as np


PACKAGE = "dev.urivf.urivftestbed2.tauri"


def control_bounds(adb, label):
    path = f"/data/local/tmp/urivf-cadence-{uuid.uuid4().hex}.xml"
    try:
        for _ in range(5):
            try:
                adb("shell", "uiautomator", "dump", path)
                tree = ET.fromstring(adb("shell", "cat", path))
            except (subprocess.CalledProcessError, ET.ParseError):
                time.sleep(0.4)
                continue
            for node in tree.iter("node"):
                text = node.get("text", "") + " " + node.get("content-desc", "")
                if node.get("package") == PACKAGE and label in text:
                    x, y, right, bottom = map(int, re.findall(r"\d+", node.get("bounds")))
                    if right > x and bottom > y:
                        return (x + right) // 2, (y + bottom) // 2
        raise RuntimeError(f"Missing control {label!r}")
    finally:
        adb("shell", "rm", "-f", path)


def cadence(file, scene):
    video = cv2.VideoCapture(str(file))
    start, end = (780, 1090) if scene == "gallery" else (395, 985)
    times = []
    previous = None
    try:
        while True:
            ok, frame = video.read()
            if not ok:
                break
            crop = cv2.cvtColor(frame[start:end, 58:474], cv2.COLOR_BGR2GRAY)
            image = cv2.resize(crop, (180, 260)).astype("int16")
            if previous is not None and np.abs(image - previous).mean() > 1.0:
                times.append(video.get(cv2.CAP_PROP_POS_MSEC))
            previous = image
    finally:
        video.release()
    gaps = np.diff(times)
    if len(gaps) < 2 or not np.all(gaps > 0):
        raise RuntimeError("Insufficient moving frames with increasing presentation timestamps")
    return {
        "scene": scene, "movingFrames": len(times),
        "meanFps": round(1000 / gaps.mean(), 1),
        "p95GapMs": round(float(np.percentile(gaps, 95)), 1),
        "maxGapMs": round(float(gaps.max()), 1),
        "over60HzBudget": int(np.count_nonzero(gaps > 1000 / 60)),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("device")
    parser.add_argument("scene", choices=["gallery", "mixed"])
    parser.add_argument("--warm-swipes", type=int, choices=[0, 1, 2], default=0,
                        help="move further into the list before recording")
    parser.add_argument("--duration-ms", type=int, default=1000)
    args = parser.parse_args()
    if not 300 <= args.duration_ms <= 4000:
        parser.error("--duration-ms must be between 300 and 4000")
    command = ["adb", "-s", args.device]

    def adb(*words):
        return subprocess.check_output([*command, *map(str, words)], timeout=30)

    size = adb("shell", "wm", "size").decode().strip().splitlines()[-1]
    if not size.endswith("1080x2340"):
        raise RuntimeError("Benchmark uses a 1080x2340 portrait screen")
    adb("shell", "am", "start", "--user", "0", "-S", "-W", "-n", PACKAGE + "/.MainActivity")
    x, y = control_bounds(adb, "입력·버튼 스크롤")
    if args.scene == "mixed":
        adb("shell", "input", "tap", x, y)
        control_bounds(adb, "끝으로")
    for _ in range(args.warm_swipes):
        adb("shell", "input", "swipe", 790, 1840, 790, 660, 700)
        time.sleep(0.3)
    time.sleep(0.8)
    remote = f"/sdcard/urivf-cadence-{uuid.uuid4().hex}.mp4"
    with tempfile.TemporaryDirectory() as directory:
        try:
            record = subprocess.Popen([*command, "shell", "screenrecord", "--size", "540x1170",
                                       "--time-limit", str(3 + (args.duration_ms + 999) // 1000),
                                       "--bit-rate", "5000000", remote])
            try:
                time.sleep(1)
                adb("shell", "input", "swipe", 790, 1840, 790, 660, args.duration_ms)
                if record.wait(timeout=12):
                    raise RuntimeError("screenrecord failed")
                windows = adb("shell", "dumpsys", "window").decode(errors="replace")
                if not any("mCurrentFocus=" in line and PACKAGE in line for line in windows.splitlines()):
                    raise RuntimeError("Testbed lost focus during the recording")
            finally:
                if record.poll() is None:
                    record.terminate()
                    record.wait(timeout=5)
            file = pathlib.Path(directory) / "scroll.mp4"
            adb("pull", remote, file)
            print(json.dumps(cadence(file, args.scene)))
        finally:
            adb("shell", "rm", "-f", remote)


if __name__ == "__main__":
    main()
