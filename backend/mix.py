"""How loud every sound is at every moment: speed, fades, crossfades, volume points and ducking.

frontend/src/mix.ts has the same sums for the preview. tests/e2e/random.spec.ts checks that both give the same
answer. Everything is worked out at the borders between frames, with straight lines in between.
"""

import math
from typing import Any, Mapping

import numpy

Json = dict[str, Any]

DUCK_BEFORE = 6  # Music starts to go down this many frames before a voice, so the first word is clear.
DUCK_AFTER = 15  # And takes this long to come back.
QUIET = 0.1  # Below this part of a voice file's loud moments, nobody is speaking.


def percent(speed: float) -> int:
    """Speeds are whole percents, so that no rounding can creep in."""
    return math.floor(speed * 100 + 0.5)


def source_frame(frame: int, speed: float) -> int:
    """Which frame of the file is heard or seen at a frame of the faster or slower version of it."""
    return frame * percent(speed) // 100


def stretched(frames: int, speed: float) -> int:
    """How many frames a file has at this speed."""
    return -(-frames * 100 // percent(speed))


def audible(project: Json) -> dict[str, float]:
    """Each sound clip's steady loudness: its own volume, its track's volume, mute and solo."""
    tracks = [t for t in project["tracks"] if t["kind"] in ("voice", "audio")]
    solo = any(t["solo"] for t in tracks)
    return {
        c["id"]: 0 if t["muted"] or c["muted"] or (solo and not t["solo"]) else t["volume"] * c["volume"]
        for t in tracks for c in t["clips"]
    }


def join(left: Json | None, right: Json | None, media: Mapping[str, Json]) -> tuple[int, int, bool]:
    """The crossfade between two clips that touch: frames before the cut, frames after it, and "one sound cut in two".

    Around the cut both clips are heard. So each needs some spare sound beyond the cut. Without it, there is no crossfade.
    """
    if not left or not right or not right["crossfade"] or left["start"] + left["length"] != right["start"]:
        return 0, 0, False
    wanted = right["crossfade"]
    left_end = left["in"] + left["length"]
    head = min(right["in"], left["length"])
    spare = stretched(media[left["mediaId"]]["audioFrames"], left["speed"]) - left_end
    tail = min(max(0, spare), right["length"])
    before = min(head, max((wanted + 1) // 2, wanted - tail))
    after = min(tail, wanted - before)
    if before + after < 2:
        return 0, 0, False
    same = all(left[key] == right[key] for key in ("mediaId", "speed", "even")) and left_end == right["in"]
    return before, after, same


def level(points: list[Json], at: numpy.ndarray) -> numpy.ndarray:
    if not points:
        return numpy.ones(len(at))
    return numpy.interp(at, [p["at"] for p in points], [p["volume"] for p in points])


def talking(project: Json, peaks: Mapping[str, numpy.ndarray], total: int) -> list[tuple[int, int]]:
    """The stretches of the timeline where someone speaks on a Voice track. Short pauses count as speaking."""
    gains = audible(project)
    active = numpy.zeros(total, bool)
    for track in project["tracks"]:
        for clip in track["clips"] if track["kind"] == "voice" else []:
            loud = peaks.get(clip["mediaId"])
            if not gains[clip["id"]] or loud is None or not len(loud):
                continue
            limit = max(3, numpy.sort(loud)[int(0.98 * (len(loud) - 1))] * QUIET)
            at = (numpy.arange(clip["length"]) + clip["in"]) * percent(clip["speed"]) // 100
            heard = numpy.where(at < len(loud), loud[numpy.minimum(at, len(loud) - 1)], 0)
            active[clip["start"] : clip["start"] + clip["length"]] |= heard >= limit
    found: list[tuple[int, int]] = []
    edges = numpy.flatnonzero(numpy.diff(numpy.concatenate([[False], active, [False]]).astype(int)))
    for first, last in zip(edges[::2].tolist(), edges[1::2].tolist()):
        if found and first - found[-1][1] <= DUCK_BEFORE + DUCK_AFTER:
            found[-1] = (found[-1][0], last)
        else:
            found.append((first, last))
    return found


def ducking(project: Json, peaks: Mapping[str, numpy.ndarray], total: int) -> numpy.ndarray:
    """0 where music plays normally, 1 where it is fully lowered. One value for each frame border."""
    amount = numpy.zeros(total + 1)
    border = numpy.arange(total + 1)
    for first, last in talking(project, peaks, total):
        down = numpy.minimum((border - (first - DUCK_BEFORE)) / DUCK_BEFORE, 1 - (border - last) / DUCK_AFTER)
        amount = numpy.maximum(amount, numpy.clip(down, 0, 1))
    return amount


def shapes(project: Json, peaks: Mapping[str, numpy.ndarray]) -> dict[str, tuple[int, numpy.ndarray]]:
    """For each sound clip: the first frame where it is heard, and its loudness at every frame border from there on."""
    media = {m["id"]: m for m in project["media"]}
    total = max((c["start"] + c["length"] for t in project["tracks"] for c in t["clips"]), default=0)
    lowered = ducking(project, peaks, total) if any(t["duck"] and t["kind"] == "audio" for t in project["tracks"]) else None
    found = {}
    for track in project["tracks"]:
        if track["kind"] not in ("voice", "audio"):
            continue
        clips = sorted(track["clips"], key=lambda c: c["start"])
        for n, clip in enumerate(clips):
            before, after, same = join(clips[n - 1] if n else None, clip, media)
            next_before, next_after, next_same = join(clip, clips[n + 1] if n + 1 < len(clips) else None, media)
            end = clip["start"] + clip["length"]
            first = clip["start"] - before
            border = numpy.arange(first, end + next_after + 1)
            curve = level(clip["points"], border - clip["start"] + clip["in"])
            ease = lambda x, straight=False: numpy.clip(x, 0, 1) if straight else numpy.sin(numpy.clip(x, 0, 1) * numpy.pi / 2)
            if before + after:
                curve = curve * ease((border - first) / (before + after), same)
            elif clip["fadeIn"]:
                curve = curve * ease((border - clip["start"]) / clip["fadeIn"])
            if next_before + next_after:
                curve = curve * ease((end + next_after - border) / (next_before + next_after), next_same)
            elif clip["fadeOut"]:
                curve = curve * ease((end - border) / clip["fadeOut"])
            if lowered is not None and track["kind"] == "audio" and track["duck"]:
                curve = curve * (1 - track["duckAmount"] * lowered[first : end + next_after + 1])
            found[clip["id"]] = first, curve
    return found
