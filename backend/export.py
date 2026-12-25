"""Makes the finished video from the original files.

The timeline is cut into stretches where the same clips are visible. Each stretch is drawn by a short FFmpeg
run, and all the pictures flow into one encoder. This keeps memory use low and makes the number of pictures exact.
"""

import shutil
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

import numpy

from .media import (
    FPS, KEEP_CLOCK, SAMPLE_RATE, SAMPLES_PER_FRAME, Info, audio_arguments, has_changed, inspect, open_image, steady, timing_input,
    video_filter,
)
from .projects import ProjectError
from .tools import Work, explain, program, run_ffmpeg

Json = dict[str, Any]
PRESET, CRF = "fast", 18


@dataclass
class Plan:
    width: int
    height: int
    total: int
    # (first frame, how many, layers from back to front)
    stretches: list[tuple[int, int, list[tuple[Json, Json]]]] = field(default_factory=list)
    sounds: list[tuple[Json, Json, float]] = field(default_factory=list)


def place(width: int, height: int, W: int, H: int, mode: str) -> tuple[int, int, int, int]:
    """Where a picture goes: left, top, width, height. frontend/src/player/draw.ts has the same sums."""
    pick = max if mode == "fill" else min
    scale = pick(W / width, H / height)
    w, h = max(2, 2 * int(width * scale / 2 + 0.5)), max(2, 2 * int(height * scale / 2 + 0.5))
    return 2 * ((W - w) // 4), 2 * ((H - h) // 4), w, h


def make_plan(project: Json) -> Plan:
    media = {m["id"]: m for m in project["media"]}
    canvas = project["canvas"]
    tracks = project["tracks"]
    total = max((c["start"] + c["length"] for t in tracks for c in t["clips"]), default=0)
    if not total:
        raise ProjectError("The timeline is empty. Add something to it first.")
    plan = Plan(canvas["width"], canvas["height"], total)

    # Video 1 is at the back. Video 3 is in front.
    layers = [t for t in tracks if t["kind"] == "video" and not t["hidden"]]
    edges = sorted({0, total, *(e for t in layers for c in t["clips"] for e in (c["start"], c["start"] + c["length"]))})
    for first, last in zip(edges, edges[1:]):
        shown = [(c, media[c["mediaId"]]) for t in layers for c in t["clips"] if c["start"] <= first < c["start"] + c["length"]]
        plan.stretches.append((first, last - first, shown))

    audible = [t for t in tracks if t["kind"] in ("voice", "audio")]
    solo = any(t["solo"] for t in audible)
    for track in audible:
        if track["muted"] or (solo and not track["solo"]):
            continue
        for clip in track["clips"]:
            gain = track["volume"] * clip["volume"]
            if not clip["muted"] and gain > 0:
                plan.sounds.append((clip, media[clip["mediaId"]], gain))
    return plan


class Export:
    def __init__(self, project: Json, project_dir: Path, target: Path, temporary: Path, work: Work, progress: Callable[[float], None]):
        self.plan = make_plan(project)
        self.project_dir, self.target, self.temporary = project_dir, target, temporary
        self.work, self.progress = work, progress
        self.found: dict[str, tuple[Path, Info]] = {}

    def original(self, media: Json) -> tuple[Path, Info]:
        if media["id"] not in self.found:
            path = (self.project_dir / media["path"]).resolve()
            if not path.is_file():
                raise ProjectError(f"The original file {media['name']} could not be found. Put it back, or use Find file in the Library.", 404)
            if has_changed(self.project_dir, media):
                raise ProjectError(f"{media['name']} was changed by another program. Refresh this page so that the editor reads it again, then export.", 409)
            self.found[media["id"]] = path, inspect(path)
        return self.found[media["id"]]

    def run(self) -> None:
        self.temporary.mkdir(parents=True, exist_ok=True)
        finished = False
        try:
            for _, _, layers in self.plan.stretches:
                for _, media in layers:
                    self.original(media)
            sound = self.mix_sound()
            self.draw_pictures(sound, self.target)
            finished = True
        finally:
            if not finished:
                self.target.unlink(missing_ok=True)
            shutil.rmtree(self.temporary, ignore_errors=True)

    # ---- Sound ----

    def mix_sound(self) -> Path:
        """Adds up all sounds at exact sample positions, just as the preview does."""
        decoded = {}
        for _, media, _ in self.plan.sounds:
            if media["id"] not in decoded:
                path, info = self.original(media)
                if info.audio_stream is None:  # Replaced by a copy without sound.
                    decoded[media["id"]] = numpy.zeros((0, 2), "<i2")
                    continue
                raw = self.temporary / f"{len(decoded)}.pcm"
                run_ffmpeg(self.work, [*KEEP_CLOCK, *timing_input(path, info), *audio_arguments(info, raw)], self.temporary / "log.txt")
                size = raw.stat().st_size // 4
                decoded[media["id"]] = numpy.memmap(raw, dtype="<i2", mode="r", shape=(size, 2)) if size else numpy.zeros((0, 2), "<i2")
        mixed = self.temporary / "mix.pcm"
        with open(mixed, "wb") as file:
            step = FPS * 2
            for first in range(0, self.plan.total, step):
                self.work.check()
                last = min(first + step, self.plan.total)
                block = numpy.zeros(((last - first) * SAMPLES_PER_FRAME, 2), numpy.float32)
                for clip, media, gain in self.plan.sounds:
                    begin, end = max(first, clip["start"]), min(last, clip["start"] + clip["length"])
                    if begin < end:
                        offset = (begin - clip["start"] + clip["in"]) * SAMPLES_PER_FRAME
                        part = decoded[media["id"]][offset : offset + (end - begin) * SAMPLES_PER_FRAME]
                        at = (begin - first) * SAMPLES_PER_FRAME
                        block[at : at + len(part)] += part.astype(numpy.float32) * (gain / 32768)
                file.write(numpy.clip(block, -1, 1).astype("<f4").tobytes())
        decoded.clear()
        return mixed

    # ---- Pictures ----

    def draw_pictures(self, sound: Path, target: Path) -> None:
        W, H, total = self.plan.width, self.plan.height, self.plan.total
        picture_bytes = W * H * 3 // 2
        black = bytes([16]) * (W * H) + bytes([128]) * (W * H // 2)
        log = self.temporary / "encoder.txt"
        with open(log, "wb") as errors:
            encoder = self.work.start(
                [
                    program("ffmpeg"), "-hide_banner", "-loglevel", "error", "-y",
                    "-f", "rawvideo", "-pix_fmt", "yuv420p", "-video_size", f"{W}x{H}", "-framerate", FPS, "-i", "pipe:0",
                    "-f", "f32le", "-ar", SAMPLE_RATE, "-ac", "2", "-i", f"file:{sound}",
                    "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-preset", PRESET, "-crf", CRF, "-maxrate", "25M", "-bufsize", "25M", "-profile:v", "high",
                    "-pix_fmt", "yuv420p", "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                    "-c:a", "aac", "-b:a", "384k", "-ar", SAMPLE_RATE, "-movflags", "+faststart", "-f", "mp4", f"file:{target}",
                ],
                stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=errors,
            )
            try:
                for first, count, layers in self.plan.stretches:
                    done = 0
                    last = black
                    if layers:
                        for last in self.stretch(first, count, layers, picture_bytes):
                            encoder.stdin.write(last)
                            done += 1
                            self.progress((first + done) / total)
                    for _ in range(count - done):  # A gap, or a source that ended a moment early.
                        self.work.check()
                        encoder.stdin.write(last)
                    self.progress((first + count) / total)
                encoder.stdin.close()
            except OSError:  # The encoder stopped. Its own message, read below, says why.
                pass
            except BaseException:
                encoder.kill()
                encoder.wait()
                raise
            finally:
                try:
                    encoder.stdin.close()
                except OSError:
                    pass
            if self.work.finish(encoder) != 0:
                raise ProjectError(explain(log.read_text("utf-8", "replace")), 500)

    def stretch(self, first: int, count: int, layers: list[tuple[Json, Json]], picture_bytes: int):
        """Draws one stretch of the timeline and yields its pictures one by one."""
        W, H = self.plan.width, self.plan.height
        inputs: list = []
        steps = [f"color=black:size={W}x{H}:rate={FPS},format=yuv420p[under0]"]
        for n, (clip, media) in enumerate(layers):
            path, info = self.original(media)
            offset = first - clip["start"] + clip["in"]
            if info.kind == "image":
                still = self.temporary / f"{media['id']}.png"
                if not still.exists():
                    image = open_image(path)
                    image.thumbnail((W * 2, H * 2))  # Never larger than the export can show.
                    image.save(still, compress_level=1)
                inputs += ["-f", "image2", "-pattern_type", "none", "-i", f"file:{still}"]
                begin = f"[{n}:v]"
                look = "format=yuva420p" if media["alpha"] else "format=yuv420p"
                colour = lambda w, h: f"scale={w}:{h}:flags=bicubic:out_color_matrix=bt709:out_range=tv,{look},setsar=1"
            else:
                inputs += timing_input(path, info, max(0, offset / FPS - 1))
                begin = f"[{n}:{info.video_stream}]{steady(info)},trim=start_pts={offset}:end_pts={offset + count},setpts=PTS-{offset},"
                colour = lambda w, h, info=info: video_filter(info, w, h)
            mode = clip["fit"]
            x, y, w, h = place(info.width, info.height, W, H, mode)
            hold = "tpad=stop=-1:stop_mode=clone"
            if mode == "blur" and (w, h) != (W, H):
                bw, bh = W // 10, H // 10
                bx, by, cw, ch = place(info.width, info.height, bw, bh, "fill")
                steps.append(f"{begin}{colour(w, h)},split[sharp{n}][soft{n}]")
                steps.append(
                    f"[soft{n}]format=yuv444p,scale={cw}:{ch}:flags=area,crop={bw}:{bh}:{-bx}:{-by},gblur=sigma=3,"
                    f"scale={W}:{H}:flags=bilinear,{hold}[back{n}]"
                )
                steps.append(f"[under{n}][back{n}]overlay=0:0:eof_action=repeat[mid{n}]")
                steps.append(f"[sharp{n}]{hold}[front{n}]")
                under = f"mid{n}"
            else:
                steps.append(f"{begin}{colour(w, h)},{hold}[front{n}]")
                under = f"under{n}"
            steps.append(f"[{under}][front{n}]overlay={x}:{y}:eof_action=repeat[under{n + 1}]")
        steps.append(f"[under{len(layers)}]format=yuv420p[out]")
        log = self.temporary / "pictures.txt"
        with open(log, "wb") as errors:
            process = self.work.start(
                [
                    program("ffmpeg"), "-hide_banner", "-loglevel", "error", "-nostdin", *KEEP_CLOCK, *inputs,
                    "-filter_complex", ";".join(steps), "-map", "[out]", "-frames:v", count, "-fps_mode", "passthrough",
                    "-f", "rawvideo", "pipe:1",
                ],
                stdout=subprocess.PIPE, stderr=errors, bufsize=picture_bytes,
            )
            try:
                while len(picture := process.stdout.read(picture_bytes)) == picture_bytes:
                    yield picture
            finally:
                process.stdout.close()
                if process.poll() is None and self.work.cancelled:
                    process.kill()
                    process.wait()
            if self.work.finish(process) != 0:
                raise ProjectError(explain(log.read_text("utf-8", "replace")), 500)


class Clock:
    """Turns progress into a time-left guess that does not jump about."""

    def __init__(self) -> None:
        self.started = time.monotonic()

    def left(self, progress: float) -> int | None:
        spent = time.monotonic() - self.started
        return round(spent / progress * (1 - progress)) if progress > 0.03 and spent > 2 else None
