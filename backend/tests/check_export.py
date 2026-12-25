"""Looks inside an exported video and reports facts as JSON. Used by the browser tests.

python -m backend.tests.check_export VIDEO [PREVIEW_PICTURE FRAME]...
"""

import json
import subprocess
import sys

import numpy
from PIL import Image

from .material import FPS, RATE, read_number


def run(*command) -> bytes:
    return subprocess.run([str(c) for c in command], check=True, capture_output=True).stdout


def inspect_export(video: str, pairs: list[tuple[str, int]] = ()) -> dict:
    data = json.loads(run("ffprobe", "-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", video))
    picture = next(s for s in data["streams"] if s["codec_type"] == "video")
    sound = next((s for s in data["streams"] if s["codec_type"] == "audio"), None)
    W, H = picture["width"], picture["height"]
    small = numpy.frombuffer(
        run("ffmpeg", "-v", "error", "-i", video, "-vf", "scale=iw/4:ih/4:flags=area,format=gray", "-f", "rawvideo", "-"), numpy.uint8
    ).reshape(-1, H // 4, W // 4)
    wide_scale = 1080 / 1920 / 4  # Where the barcode of a 1920x1080 clip lands when it is fitted into the frame.
    wide_top = (1920 - 608) / 2 / 4
    flashes = [bool(p[-40:].mean() > 200) for p in small]

    report = {
        "codec": picture["codec_name"], "profile": picture["profile"], "width": W, "height": H, "rate": picture["avg_frame_rate"],
        "pixels": picture["pix_fmt"], "colour": [picture.get("color_space"), picture.get("color_range")],
        "frames": int(picture["nb_read_frames"]), "seconds": float(data["format"]["duration"]),
        "audio": sound and [sound["codec_name"], sound["sample_rate"], sound["channels"]],
        "back": [read_number(p, 15, 10, 15) for p in small],
        "front": [read_number(p, 60 * wide_scale, wide_top + 40 * wide_scale, 60 * wide_scale) for p in small],
        "flashStarts": [n for n in range(1, len(flashes)) if flashes[n] and not flashes[n - 1]],
        "fastStart": b"moov" in open(video, "rb").read(4096),
    }
    if sound:
        samples = numpy.frombuffer(run("ffmpeg", "-v", "error", "-i", video, "-map", "0:a", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-f", "f32le", "-"), "<f4")
        loud = numpy.abs(samples) > 0.2
        starts, quiet_until = [], 0
        for at in numpy.flatnonzero(loud):
            if at >= quiet_until:
                starts.append(at / RATE * FPS)
            quiet_until = at + RATE // 20
        report["beepStarts"] = [round(float(s), 3) for s in starts]
        report["soundSeconds"] = len(samples) / RATE
    report["difference"] = []
    for preview, frame in pairs:
        exported = numpy.frombuffer(
            run("ffmpeg", "-v", "error", "-i", video, "-vf", f"select=eq(n\\,{frame})", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"),
            numpy.uint8,
        ).reshape(H, W, 3)
        # Compared at a quarter of the size: the preview is made from smaller copies, so fine detail is softer by design.
        a = numpy.asarray(Image.fromarray(exported).resize((W // 4, H // 4), Image.Resampling.BOX), numpy.int16)
        b = numpy.asarray(Image.open(preview).convert("RGB").resize((W // 4, H // 4), Image.Resampling.BOX), numpy.int16)
        report["difference"].append(round(float(numpy.abs(a - b).mean()), 2))
    return report


if __name__ == "__main__":
    video, *rest = sys.argv[1:]
    print(json.dumps(inspect_export(video, [(rest[i], int(rest[i + 1])) for i in range(0, len(rest), 2)])))
