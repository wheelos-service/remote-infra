"""Check four encoded synthetic streams against independent OpenCV models."""

import argparse
import json
from pathlib import Path
import subprocess

import cv2
import numpy as np


WIDTH, HEIGHT = 640, 480
DEVICES = ["/dev/video0", "/dev/video7", "/dev/video2", "/dev/video5"]
# Rear first to exercise routing by device and track rather than profile order.
LENSES = [
    (3, "camera-rear-center", "equidistant", 240, [-0.125, 0.03, 0, 0], 226),
    (1, "camera-center", "plumb_bob", 450, [-0.2, 0.035, 0.001, -0.002, 0], 418),
]


def intrinsics(f):
    return np.array([[f, 0, WIDTH / 2], [0, f, HEIGHT / 2], [0, 0, 1]], np.float64)


def pattern():
    y, x = np.indices((HEIGHT, WIDTH))
    return np.uint8(122 + 44 * np.sin(0.1 * x) + 44 * np.sin(0.13 * y)
                    + 23 * np.cos(0.2 * (x + y)))


def prepare(directory, runtime_dir):
    directory.mkdir(exist_ok=True)
    config = dict(backend="x86", devices=DEVICES, width=WIDTH, height=HEIGHT + 4,
                  fps=20, gpu=0, output_width=WIDTH, output_height=HEIGHT,
                  bitrate_bps=8000000, keyframe_interval=10, rectification=[])
    packed = np.full((HEIGHT + 4, WIDTH, 2), 128, dtype=np.uint8)
    packed[:, :, 0] = np.pad(pattern(), ((2, 2), (0, 0)), constant_values=16)
    with (directory / "input.yuyv").open("xb") as frame:
        frame.write(packed.tobytes())
    for index, track, model, f, distortion, output_f in LENSES:
        name = track + ".yaml"
        with (directory / name).open("x") as calibration:
            calibration.write(f"width: {WIDTH}\nheight: {HEIGHT}\n"
                              f"K: {intrinsics(f).ravel().tolist()}\n"
                              f"distortion_model: {model}\nD: {distortion}\n")
        config["rectification"].append(dict(
            device=DEVICES[index], track=track, first_row=2,
            calibration=str(runtime_dir / name),
            output_intrinsics=intrinsics(output_f).ravel().tolist()))
    with (directory / "cameras.json").open("x") as settings:
        json.dump(config, settings, indent=2)


def check(directory):
    size = WIDTH, HEIGHT
    active = pattern()
    plain = cv2.resize(np.pad(active, ((2, 2), (0, 0)), constant_values=16), size)
    expected = [plain] * 4
    for index, _, model, f, distortion, output_f in LENSES:
        camera = cv2.fisheye if model == "equidistant" else cv2
        x, y = camera.initUndistortRectifyMap(
            intrinsics(f), np.asarray(distortion, np.float64), np.eye(3),
            intrinsics(output_f), size, cv2.CV_32FC1)
        expected[index] = cv2.remap(active, x, y, cv2.INTER_LINEAR)
        expected[index][(x < 0) | (y < 0) | (x > WIDTH - 1) | (y > HEIGHT - 1)] = 16
    for index, device in enumerate(DEVICES):
        raw = subprocess.check_output([
            "ffmpeg", "-v", "error", "-f", "h264", "-i", directory / f"out-{index}.h264",
            "-pix_fmt", "yuv420p", "-f", "rawvideo", "-"])
        frames = np.frombuffer(raw, np.uint8).reshape(-1, HEIGHT * 3 // 2, WIDTH)
        luma = frames[:, :HEIGHT].astype(np.float32)
        errors = [np.abs(luma - image).mean(axis=(1, 2)) for image in expected]
        print(device, len(frames), "frames, mean luma error", round(float(errors[index].mean()), 3))
        if len(frames) < 20 or np.any(errors[index] >= 2):
            raise SystemExit(f"{device} did not match its reference")
        for other, error in enumerate(errors):
            if expected[other] is not expected[index] and np.any(error <= 14):
                raise SystemExit(f"{device} unexpectedly matched {DEVICES[other]}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "check"])
    parser.add_argument("directory", type=Path)
    parser.add_argument("--runtime-dir", type=Path, help="fixture path inside the test container")
    args = parser.parse_args()
    if args.action == "prepare":
        prepare(args.directory, args.runtime_dir or args.directory.resolve())
    else:
        check(args.directory)
