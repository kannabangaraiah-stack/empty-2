"""Makes test videos in which every picture carries its own number, as a barcode of 12 black or white squares.

Certain frames also have a white flash and a beep that start together. Used by the Python and browser tests.
Run as a program: python -m backend.tests.material FOLDER
"""

import subprocess
import sys
from pathlib import Path

import numpy

FPS, RATE = 30, 48_000
BITS, SQUARE = 12, 60
FLASHES = (45, 120, 195, 270)
FLASH_FRAMES = 3


def picture(number: int, width: int, height: int, colour: tuple[int, int, int], flash: bool) -> bytes:
    image = numpy.empty((height, width, 3), numpy.uint8)
    image[:] = colour
    for bit in range(BITS):
        image[40 : 40 + SQUARE, 60 + bit * SQUARE : 60 + (bit + 1) * SQUARE] = 255 if number >> bit & 1 else 0
    if flash:
        image[height * 3 // 4 :] = 255
    return image.tobytes()


def read_number(gray: numpy.ndarray, x: float = 60, y: float = 40, square: float = SQUARE) -> int:
    """Reads the barcode back from a grey picture."""
    return sum(
        int(gray[int(y + square / 2), int(x + (bit + 0.5) * square)] > 128) << bit for bit in range(BITS)
    )


def beeps(frames: int, pitch: int) -> numpy.ndarray:
    sound = numpy.zeros((frames * RATE // FPS, 2), numpy.float32)
    for flash in FLASHES:
        start, length = flash * RATE // FPS, FLASH_FRAMES * RATE // FPS
        if start + length <= len(sound):
            sound[start : start + length] = 0.5 * numpy.cos(2 * numpy.pi * pitch * numpy.arange(length) / RATE)[:, None]
    return sound


def make(target: Path, width=1080, height=1920, frames=300, colour=(40, 60, 120), pitch=1000, codec=(), audio=(), rate=FPS) -> Path:
    sound = target.with_suffix(".beeps")
    sound.write_bytes(beeps(frames, pitch).tobytes())
    command = [
        "ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}", "-r", str(rate), "-i", "-",
        "-f", "f32le", "-ar", str(RATE), "-ac", "2", "-i", sound,
        "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
        *(codec or ("-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p")), *(audio or ("-c:a", "aac", "-b:a", "192k")), target,
    ]
    process = subprocess.Popen([str(c) for c in command], stdin=subprocess.PIPE)
    for n in range(frames * rate // FPS):
        shown = n * FPS // rate
        process.stdin.write(picture(shown, width, height, colour, any(f <= shown < f + FLASH_FRAMES for f in FLASHES)))
    process.stdin.close()
    sound_done = process.wait()
    sound.unlink()
    assert sound_done == 0
    return target


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    make(folder / "tall.mp4")
    make(folder / "wide.mp4", 1920, 1080, colour=(150, 70, 30), pitch=440)
