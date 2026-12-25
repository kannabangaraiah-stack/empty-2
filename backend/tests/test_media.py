"""Files as phones and WhatsApp really make them: turned, uneven, HDR, HEIC, odd sample rates."""

import hashlib
import subprocess
from pathlib import Path

import numpy
import pillow_heif
import pytest
from PIL import Image

from backend.export import Export, make_plan
from backend.media import SAMPLES_PER_FRAME, inspect, prepare
from backend.projects import ProjectError, ProjectStore
from backend.tests.check_export import inspect_export
from backend.tests.material import beeps, make, read_number
from backend.tools import Work


def ffmpeg(*arguments) -> None:
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", *map(str, arguments)], check=True)


def prepared(source: Path, folder: Path) -> tuple[dict, Path]:
    before = hashlib.sha256(source.read_bytes()).digest(), source.stat().st_mtime_ns
    facts = prepare(source, inspect(source), folder, Work(), lambda p: None)
    assert (hashlib.sha256(source.read_bytes()).digest(), source.stat().st_mtime_ns) == before, "the original was touched"
    return facts, folder


def pictures(folder: Path) -> numpy.ndarray:
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", folder / "video.ivf", "-pix_fmt", "gray", "-f", "rawvideo", "-"], check=True, capture_output=True
    ).stdout
    import json
    contents = json.loads((folder / "video.json").read_text())
    return numpy.frombuffer(raw, numpy.uint8).reshape(-1, contents["height"], contents["width"])


def numbers(folder: Path, original_width: int) -> list[int]:
    shown = pictures(folder)
    scale = shown.shape[2] / original_width
    return [read_number(p, 60 * scale, 40 * scale, 60 * scale) for p in shown]


def test_a_turned_phone_video_stands_upright(tmp_path):
    lying = make(tmp_path / "lying.mp4", 1920, 1080, frames=15)
    ffmpeg("-display_rotation", "-90", "-i", lying, "-c", "copy", tmp_path / "turned.mp4")
    facts, folder = prepared(tmp_path / "turned.mp4", tmp_path / "out")
    assert (facts["width"], facts["height"], facts["frames"]) == (1080, 1920, 15)
    first = pictures(folder)[0]
    assert first.shape[0] > first.shape[1]


@pytest.mark.parametrize("rate", [60, 30])
def test_other_frame_rates_keep_every_moment_in_place(tmp_path, rate):
    facts, folder = prepared(make(tmp_path / "v.mp4", 540, 960, frames=60, rate=rate), tmp_path / "out")
    assert facts["frames"] == 60
    assert all(abs(n - i) <= 1 for i, n in enumerate(pictures_numbers_small(folder)))


def pictures_numbers_small(folder: Path) -> list[int]:
    # A 540-wide picture has room for the first 8 squares only, which is enough to count to 255.
    shown = pictures(folder)
    return [sum(int(p[70, 60 + bit * 60 + 30] > 128) << bit for bit in range(8)) for p in shown]


def test_uneven_frame_timing_does_not_drift(tmp_path):
    """Phones skip pictures in dim light. Dropping two of every five must not make the video shorter."""
    even = make(tmp_path / "even.mp4", 540, 960, frames=120)
    ffmpeg("-i", even, "-vf", "select='not(mod(n,5)-1)+not(mod(n,5)-3)+not(mod(n,5))'", "-fps_mode", "vfr", "-c:v", "libx264", "-c:a", "copy", tmp_path / "uneven.mp4")
    facts, folder = prepared(tmp_path / "uneven.mp4", tmp_path / "out")
    assert abs(facts["frames"] - 120) <= 1
    assert all(abs(n - i) <= 1 for i, n in enumerate(pictures_numbers_small(folder)))


def test_iphone_hdr_becomes_normal_colours(tmp_path):
    """A mid grey in HLG must come out as a mid grey, not washed out or nearly black."""
    ffmpeg(
        "-f", "lavfi", "-i", "color=c=0x808080:s=1920x1080:r=30:d=0.5,format=yuv420p10le", "-c:v", "libx265", "-x265-params", "log-level=error",
        "-tag:v", "hvc1", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc", tmp_path / "hdr.mov",
    )
    facts, folder = prepared(tmp_path / "hdr.mov", tmp_path / "out")
    assert facts["frames"] == 15 and facts["audioFrames"] == 0
    level = pictures(folder)[5].mean()
    assert 70 < level < 200, level


@pytest.mark.parametrize("name,codec", [
    ("a.opus", "libopus"), ("a.ogg", "libvorbis"), ("a.aac", "aac"), ("a.m4a", "aac"), ("a.mp3", "libmp3lame"), ("a.wav", "pcm_s16le"),
])
@pytest.mark.parametrize("rate", [44100, 48000])
def test_whatsapp_and_music_formats_keep_their_timing(tmp_path, name, codec, rate):
    raw = tmp_path / "beeps.raw"
    raw.write_bytes(beeps(150, 1000).tobytes())
    out_rate = 48000 if codec == "libopus" else rate
    ffmpeg("-f", "f32le", "-ar", 48000, "-ac", 2, "-i", raw, "-ar", out_rate, "-c:a", codec, tmp_path / name)
    facts, folder = prepared(tmp_path / name, tmp_path / "out")
    assert facts["kind"] == "audio" and abs(facts["audioFrames"] - 150) <= 3
    sound = numpy.abs(numpy.fromfile(folder / "audio.pcm", "<i2").reshape(-1, 2)[:, 0].astype(int)) > 6000
    first = int(numpy.argmax(sound)) / SAMPLES_PER_FRAME
    # A raw .aac file has no way to say how much silence its encoder added, so it may be 1 to 2 frames late.
    assert abs(first - 45) < (2.1 if name.endswith(".aac") else 0.25), first


def test_photos_including_heic_and_turned_ones(tmp_path):
    pillow_heif.register_heif_opener()
    photo = Image.new("RGB", (400, 200), (200, 30, 30))
    photo.save(tmp_path / "a.heic")
    turned = Image.Exif()
    turned[0x0112] = 6
    photo.save(tmp_path / "b.jpg", exif=turned)
    Image.new("RGBA", (300, 300), (0, 0, 255, 100)).save(tmp_path / "c.png")
    a, folder = prepared(tmp_path / "a.heic", tmp_path / "out-a")
    assert (a["kind"], a["width"], a["height"]) == ("image", 400, 200)
    red = Image.open(folder / "image.webp").convert("RGB").getpixel((200, 100))
    assert red[0] > 180 and red[1] < 60
    b, _ = prepared(tmp_path / "b.jpg", tmp_path / "out-b")
    assert (b["width"], b["height"]) == (200, 400)
    c, _ = prepared(tmp_path / "c.png", tmp_path / "out-c")
    assert c["alpha"] is True


@pytest.mark.parametrize("name,content", [("notes.txt", b"hello"), ("broken.mp4", b"\x00" * 5000), ("empty.mp3", b""), ("fake.jpg", b"not a photo")])
def test_unsupported_files_get_a_clear_message(tmp_path, name, content):
    (tmp_path / name).write_bytes(content)
    with pytest.raises(ProjectError) as problem:
        info = inspect(tmp_path / name)
        prepare(tmp_path / name, info, tmp_path / "out", Work(), lambda p: None)
    assert len(str(problem.value)) > 15 and "Traceback" not in str(problem.value)


def project_with(store: ProjectStore, sources: list[Path], clips: dict[str, list[dict]]) -> tuple[dict, Path]:
    made = store.create("Test")
    folder = store.root / made["folder"]
    project = made["project"]
    for n, source in enumerate(sources):
        facts, _ = prepared(source, folder / "cache" / f"m{n}")
        project["media"].append({"id": f"m{n}", "name": source.name, "path": str(source), "pathKind": "absolute", **facts})
    for track in project["tracks"]:
        track["clips"] = clips.get(track["id"], [])
    store.save(made["folder"], project, 1, "test", False)
    return store.open(made["folder"])["project"], folder


def clip(n: int, start: int, length: int, begin: int = 0, media: str = "m0", **more) -> dict:
    return {"id": f"c{n}", "mediaId": media, "start": start, "length": length, "in": begin, "fit": "fit", **more}


def test_export_follows_cuts_gaps_and_volume(tmp_path):
    source = make(tmp_path / "tall.mp4", frames=60)
    project, folder = project_with(ProjectStore(tmp_path / "p"), [source], {
        "video-1": [clip(1, 0, 20, 40), clip(2, 30, 20, 5)], "audio-1": [clip(3, 0, 60, 0)],
    })
    target = tmp_path / "out.mp4"
    Export(project, folder, target, folder / "cache" / "x", Work(), lambda p: None).run()
    report = inspect_export(str(target))
    assert report["frames"] == 60 and report["rate"] == "30/1"
    assert report["back"][:20] == list(range(40, 60)) and report["back"][30:50] == list(range(5, 25))
    assert report["back"][20:30] == [0] * 10 and report["back"][50:] == [0] * 10
    assert report["beepStarts"] == [45.0]
    assert not (folder / "cache" / "x").exists() and not list(tmp_path.glob("*.part"))


def test_plan_obeys_mute_solo_hide_and_volume():
    media = [{"id": "m0", "name": "a", "kind": "video"}]
    def track(name, kind, **controls):
        return {"id": name, "kind": kind, "clips": [{**clip(1, 0, 10), "volume": 0.5, "muted": False}], "muted": False, "solo": False, "hidden": False, "volume": 0.5, **controls}
    base = {"canvas": {"width": 1080, "height": 1920}, "media": media}
    plan = make_plan({**base, "tracks": [track("v", "video"), track("a", "audio"), track("b", "voice")]})
    assert [s[2] for s in plan.sounds] == [0.25, 0.25] and len(plan.stretches[0][2]) == 1
    assert len(make_plan({**base, "tracks": [track("a", "audio"), track("b", "voice", muted=True)]}).sounds) == 1
    assert len(make_plan({**base, "tracks": [track("a", "audio"), track("b", "voice", solo=True)]}).sounds) == 1
    assert make_plan({**base, "tracks": [track("v", "video", hidden=True)]}).stretches[0][2] == []


def test_cancelled_export_leaves_nothing_behind(tmp_path):
    source = make(tmp_path / "tall.mp4", frames=60)
    project, folder = project_with(ProjectStore(tmp_path / "p"), [source], {"video-1": [clip(1, 0, 60)]})
    work = Work()
    with pytest.raises(Exception) as stopped:
        Export(project, folder, tmp_path / "out.mp4", folder / "cache" / "x", work, lambda p: p > 0.2 and work.cancel()).run()
    assert type(stopped.value).__name__ == "Cancelled"
    assert not list(tmp_path.glob("out*")) and not (folder / "cache" / "x").exists()


def test_missing_original_is_explained(tmp_path):
    source = make(tmp_path / "tall.mp4", frames=15)
    project, folder = project_with(ProjectStore(tmp_path / "p"), [source], {"video-1": [clip(1, 0, 15)]})
    source.rename(tmp_path / "moved.mp4")
    with pytest.raises(ProjectError, match="tall.mp4 could not be found"):
        Export(project, folder, tmp_path / "out.mp4", folder / "cache" / "x", Work(), lambda p: None).run()
