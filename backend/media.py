"""Reading the user's videos, sounds and photos, and making small preview copies of them.

Originals are only ever opened for reading.

Timing rule for the whole app: everything is counted in whole project frames (30 each second).
Frame n of a preview copy is, by construction, the picture the export uses for frame n.
"""

import hashlib
import json
import math
import struct
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable
from uuid import uuid4

import numpy
import pillow_heif
from PIL import Image, ImageCms, ImageOps

from .mix import percent
from .projects import ProjectError, patiently
from .tools import Work, probe, run_ffmpeg, source

FPS = 30
SAMPLE_RATE = 48_000
SAMPLES_PER_FRAME = SAMPLE_RATE // FPS
KEYFRAME_EVERY = 10  # Preview copies can start decoding at every 10th frame, so jumping around is quick.
PREVIEW_SHORT_SIDE = 540

VIDEO_TYPES = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".3gp", ".mts", ".m2ts"}
AUDIO_TYPES = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac", ".amr"}
IMAGE_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".avif", ".gif", ".bmp", ".tif", ".tiff"}

HDR_TRANSFERS = {"smpte2084", "arib-std-b67"}

pillow_heif.register_heif_opener()
Image.MAX_IMAGE_PIXELS = 150_000_000  # Pillow refuses files at twice this. Phones reach 200 million.


@dataclass
class Info:
    kind: str  # video, audio or image
    seconds: float = 0
    width: int = 0  # As displayed, after any rotation.
    height: int = 0
    video_stream: int | None = None
    audio_stream: int | None = None
    channels: int = 0
    transfer: str = ""
    primaries: str = ""
    matrix: str = ""
    start: float = 0  # Where the file's own clock begins. Camcorder files rarely start at 0.
    jumpable: bool = True

    @property
    def hdr(self) -> bool:
        return self.transfer in HDR_TRANSFERS


def _ratio(text: str | None) -> float:
    try:
        top, bottom = (text or "1:1").split(":")
        return int(top) / int(bottom) or 1
    except (ValueError, ZeroDivisionError):
        return 1


def check_type(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix not in VIDEO_TYPES | AUDIO_TYPES | IMAGE_TYPES:
        raise ProjectError(f"my-editor cannot use {suffix or 'this kind of'} files. Try MP4, MOV, MP3, WAV, OPUS, JPG, PNG or HEIC.", 415)
    return suffix


RECIPE = 2  # Goes up when preview copies are made differently, so that old ones are remade.


def stamp(path: Path) -> dict[str, int]:
    """Tells whether a file was changed later by another program."""
    facts = path.stat()
    return {"size": facts.st_size, "modified": facts.st_mtime_ns // 1_000_000}


def has_changed(project_dir: Path, media: dict[str, Any]) -> bool:
    """True if the original is no longer the file its preview copy was made from."""
    original = project_dir / media["path"]
    try:
        made_from = json.loads((project_dir / "cache" / media["id"] / "source.json").read_text())
        return original.is_file() and any(made_from[key] != value for key, value in stamp(original).items())
    except (OSError, ValueError, KeyError):
        return False


def is_outdated(project_dir: Path, media: dict[str, Any]) -> bool:
    try:
        return json.loads((project_dir / "cache" / media["id"] / "source.json").read_text()).get("recipe") != RECIPE
    except (OSError, ValueError):
        return False


def inspect(path: Path) -> Info:
    suffix = check_type(path)
    if not path.is_file():
        raise ProjectError("The file could not be found.", 404)
    if path.stat().st_size == 0:
        raise ProjectError("This file is empty.", 422)
    if suffix in IMAGE_TYPES:
        width, height = open_image(path).size
        return Info("image", width=width, height=height)

    data = probe(path)
    about = data.get("format", {})
    info = Info("audio", seconds=float(about.get("duration") or 0), start=float(about.get("start_time") or 0))
    # Camcorder files (.mts) have no list of places to jump to, so jumping can land after the wanted picture.
    info.jumpable = about.get("format_name") != "mpegts"
    for stream in data.get("streams", []):
        info.seconds = info.seconds or float(stream.get("duration") or 0)
        if stream.get("codec_type") == "audio" and info.audio_stream is None and stream.get("codec_name"):
            info.audio_stream, info.channels = stream["index"], stream.get("channels", 0)
        # Music files can carry a cover picture, which FFmpeg lists as a one-frame video.
        elif stream.get("codec_type") == "video" and info.video_stream is None and not stream["disposition"].get("attached_pic"):
            info.video_stream = stream["index"]
            info.transfer, info.primaries, info.matrix = (stream.get(f"color_{k}", "") for k in ("transfer", "primaries", "space"))
            width, height = round(stream["width"] * _ratio(stream.get("sample_aspect_ratio"))), stream["height"]
            turn = next((s["rotation"] for s in stream.get("side_data_list", []) if "rotation" in s), 0)
            info.width, info.height = (height, width) if round(turn) % 180 else (width, height)
    if info.video_stream is not None and suffix in VIDEO_TYPES:
        info.kind = "video"
    elif info.audio_stream is None:
        raise ProjectError("There is no picture or sound in this file.", 422)
    else:
        info.video_stream = None
    return info


# ---- The shared FFmpeg recipes. Preview copies and export both use these, which is why they match. ----

def timing_input(path: Path, info: Info, seek: float = 0) -> list[str]:
    """Reads a file with its own clock kept exactly, however far into it we jump."""
    jump = ["-ss", f"{seek:.3f}", "-noaccurate_seek"] if seek > 0 and info.jumpable else []
    return [*jump, *source(path)]


KEEP_CLOCK = ["-copyts"]


def video_filter(info: Info, width: int, height: int) -> str:
    """Resize, then normal (SDR, BT.709) colours. HDR phone video is toned down to look right on every screen."""
    size = f"scale={width}:{height}:flags=bicubic"
    if info.hdr:
        known = lambda value, usual: usual if value in ("", "unknown") else value
        given = f"color_primaries={known(info.primaries, 'bt2020')}:colorspace={known(info.matrix, 'bt2020nc')}"
        return (
            f"{size},setparams={given},zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,"
            "zscale=t=bt709:m=bt709:r=tv,format=yuv420p,setsar=1"
        )
    if info.matrix in ("", "unknown") and min(info.width, info.height) >= 720:
        size += ":in_color_matrix=bt709"  # HD video that does not name its colours nearly always means these.
    return f"{size}:out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1"


def steady(info: Info) -> str:
    """Variable-frame-rate phone video becomes exactly 30 evenly spaced pictures a second, counted from the file's start."""
    return f"setpts=PTS-{info.start:.6f}/TB,fps={FPS}:start_time=0"


def audio_arguments(info: Info, target: Path) -> list[str]:
    """Any sound becomes plain 48 kHz stereo, with silence filled in where the file has gaps."""
    # Left alone, FFmpeg would make a one-channel recording quieter when it spreads it over two.
    both = "pan=stereo|c0=c0|c1=c0," if info.channels == 1 else ""
    return [
        "-map", f"0:{info.audio_stream}", "-af", f"{both}asetpts=PTS-{info.start:.6f}/TB,aresample={SAMPLE_RATE}:async=1:first_pts=0",
        "-ac", "2", "-c:a", "pcm_s16le", "-f", "s16le", f"file:{target}",
    ]


def open_image(path: Path) -> Image.Image:
    """A photo the right way up, in normal colours."""
    try:
        with Image.open(path) as file:
            image = ImageOps.exif_transpose(file)
            profile = image.info.get("icc_profile")
            image = image.convert("RGBA" if image.has_transparency_data else "RGB")
        if profile:
            try:
                import io

                own = ImageCms.ImageCmsProfile(io.BytesIO(profile))
                ImageCms.profileToProfile(image, own, ImageCms.createProfile("sRGB"), inPlace=True)
            except (ImageCms.PyCMSError, OSError):
                pass  # An unreadable colour profile: the photo's own numbers are close enough.
        return image
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as error:
        raise ProjectError("This picture is damaged or too large to open.", 422) from error


# ---- Preview copies ----

def preview_size(width: int, height: int) -> tuple[int, int]:
    scale = min(1, PREVIEW_SHORT_SIDE / min(width, height), 1920 / max(width, height))
    return max(2, 2 * round(width * scale / 2)), max(2, 2 * round(height * scale / 2))


def read_frame_sizes(ivf: Path) -> list[int]:
    """The preview copy's table of contents: how many bytes each picture takes."""
    sizes = []
    with open(ivf, "rb") as file:
        file.seek(32)
        while len(header := file.read(12)) == 12:
            size, number = struct.unpack("<IQ", header)
            first = file.read(1)
            if number != len(sizes) or (number % KEYFRAME_EVERY == 0 and first[0] & 1):
                raise ProjectError("The preview copy came out wrong. Please report this file.", 500)
            sizes.append(size)
            file.seek(size - 1, 1)
    return sizes


def prepare(path: Path, info: Info, folder: Path, work: Work, progress: Callable[[float], None]) -> dict[str, Any]:
    """Makes the preview copies in `folder` and returns the exact facts the project stores about this file."""
    folder.mkdir(parents=True, exist_ok=True)
    log = folder / "log.txt"
    facts: dict[str, Any] = {"kind": info.kind, "width": info.width, "height": info.height, "frames": 0, "audioFrames": 0, "alpha": False}

    if info.kind == "image":
        image = open_image(path)
        facts["alpha"] = image.mode == "RGBA" and image.getextrema()[3][0] < 255
        image = image if facts["alpha"] else image.convert("RGB")
        for name, limit in (("image", 1920), ("thumb", 320)):
            small = image.copy()
            small.thumbnail((limit, limit), Image.Resampling.LANCZOS)
            small.save(folder / f"{name}.webp", quality=92)
        return facts

    video, sound = folder / "video.ivf", folder / "audio.pcm"
    outputs: list = []
    if info.kind == "video":
        width, height = preview_size(info.width, info.height)
        outputs += [
            "-map", f"0:{info.video_stream}", "-vf", f"{steady(info)},{video_filter(info, width, height)}",
            # One thread: more are no faster here, and on a busy computer they make this ten times slower.
            "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-threads", "1", "-b:v", "2500k", "-qmin", "4", "-qmax", "36",
            "-g", str(KEYFRAME_EVERY), "-force_key_frames", f"expr:not(mod(n,{KEYFRAME_EVERY}))",
            "-auto-alt-ref", "0", "-lag-in-frames", "0", "-f", "ivf", f"file:{video}",
        ]
    if info.audio_stream is not None:
        outputs += audio_arguments(info, sound)
    run_ffmpeg(
        work, [*KEEP_CLOCK, *timing_input(path, info), *outputs], log,
        lambda seconds: progress(min(0.98, seconds / info.seconds) if info.seconds else 0),
    )

    if info.kind == "video":
        sizes = read_frame_sizes(video)
        if not sizes:
            raise ProjectError("There are no pictures in this video.", 422)
        facts["frames"] = len(sizes)
        (folder / "video.json").write_text(json.dumps({"width": width, "height": height, "keyframeEvery": KEYFRAME_EVERY, "sizes": sizes}))
        moment = min(FPS, len(sizes) // 2) / FPS
        run_ffmpeg(work, ["-ss", f"{moment:.3f}", "-i", f"file:{video}", "-frames:v", "1", "-vf", "scale=-2:240", "-update", "1", f"file:{folder / 'thumb.webp'}"], log)
    if info.audio_stream is not None:
        facts["audioFrames"] = write_waveform(sound, folder / "peaks.bin")
    if not facts["frames"] and not facts["audioFrames"]:
        raise ProjectError("There is no picture or sound in this file.", 422)
    log.unlink(missing_ok=True)
    return facts


# ---- Faster, slower and evened-out versions of a sound. Preview and export both make them with these recipes. ----

# "Even voice level" brings every voice to this loudness. Set here on purpose: FFmpeg's own defaults (-24) are for TV.
VOICE_TARGET = {"target": -16.0, "peak": -1.5, "range": 11.0}
RAW_SOUND = ["-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "2"]


def speed_filters(speed: float) -> list[str]:
    """FFmpeg's atempo changes speed and keeps the pitch. It sounds best between half and double, so it is used in steps."""
    left = percent(speed) / 100
    filters = []
    while left != 1:
        part = min(2.0, max(0.5, left))
        filters.append(f"atempo={part:.6f}")
        if part < 1:  # When slowing down, atempo is early by about this much. Measured with speech-like sound.
            filters.append(f"adelay={round(400 / part)}S:all=1")
        left = round(left / part, 6)
    return filters


def loudness_filter(even: dict[str, float], measured: bool) -> str:
    first = f"loudnorm=I={even['target']}:TP={even['peak']}:LRA={even['range']}"
    if not measured:
        return f"{first}:print_format=json"
    return (
        f"{first}:measured_I={even['measured']}:measured_TP={even['measuredPeak']}:measured_LRA={even['measuredRange']}"
        f":measured_thresh={even['measuredThreshold']}:offset={even['offset']}:linear=true"
    )


def measure_voice(work: Work, sound: Path, log: Path, progress: Callable[[float], None]) -> dict[str, float] | None:
    """The first of loudnorm's two passes: only listens. The second pass is in make_version.

    None if there is nothing to measure: silence, or less than about half a second of sound.
    """
    seconds = sound.stat().st_size / 4 / SAMPLE_RATE
    text = run_ffmpeg(
        work, ["-loglevel", "info", *RAW_SOUND, "-i", f"file:{sound}", "-af", loudness_filter(VOICE_TARGET, False), "-f", "null", "-"], log,
        lambda done: progress(min(0.98, done / seconds) if seconds else 0),
    )
    found = json.loads(text[text.rindex("{") : text.rindex("}") + 1])
    numbers = {key: float(found[f"{name}"]) for key, name in (
        ("measured", "input_i"), ("measuredPeak", "input_tp"), ("measuredRange", "input_lra"), ("measuredThreshold", "input_thresh"), ("offset", "target_offset"),
    )}
    if not all(math.isfinite(n) for n in numbers.values()) or numbers["measured"] < -69:
        return None
    # Extremely distorted sound can measure above 0, which the second pass does not accept.
    return {**VOICE_TARGET, **numbers, "measured": min(0.0, numbers["measured"]), "measuredThreshold": min(0.0, numbers["measuredThreshold"])}


def version_name(speed: float, even: dict[str, float] | None) -> str | None:
    """A file name for one version of a sound. None if it is simply the sound itself."""
    if percent(speed) == 100 and not even:
        return None
    text = json.dumps([percent(speed), even and {key: float(value) for key, value in even.items()}], sort_keys=True)
    return f"version-{hashlib.sha256(text.encode()).hexdigest()[:16]}.pcm"


def make_version(work: Work, sound: Path, target: Path, speed: float, even: dict[str, float] | None) -> None:
    samples = sound.stat().st_size // 4
    length = -(-samples * 100 // percent(speed))
    # loudnorm sometimes works at a higher sample rate inside, so its result is brought back to ours.
    filters = [loudness_filter(even, True), f"aresample={SAMPLE_RATE}"] if even else []
    filters += [*speed_filters(speed), f"atrim=end_sample={length}", f"apad=whole_len={length}"]
    unfinished = target.with_name(f"{target.name}.{uuid4().hex[:6]}.part")
    try:
        run_ffmpeg(work, [*RAW_SOUND, "-i", f"file:{sound}", "-af", ",".join(filters), *RAW_SOUND, f"file:{unfinished}"], unfinished.with_suffix(".txt"))
        patiently(lambda: unfinished.replace(target))
    finally:
        unfinished.unlink(missing_ok=True)
        unfinished.with_suffix(".txt").unlink(missing_ok=True)


def loudest_moments(samples: numpy.ndarray) -> bytes:
    """One value (0 to 255) for each project frame."""
    step = SAMPLES_PER_FRAME * 2
    peaks = bytearray()
    for start in range(0, len(samples), step * 1000):
        block = numpy.abs(samples[start : start + step * 1000].astype(numpy.int32))
        block = numpy.pad(block, (0, -len(block) % step)).reshape(-1, step)
        peaks += numpy.minimum(block.max(axis=1) >> 7, 255).astype(numpy.uint8).tobytes()
    return bytes(peaks)


def write_waveform(sound: Path, target: Path) -> int:
    """Returns how many frames of sound there are."""
    peaks = loudest_moments(numpy.memmap(sound, dtype="<i2", mode="r") if sound.stat().st_size else numpy.zeros(0, "<i2"))
    target.write_bytes(peaks)
    return len(peaks)
